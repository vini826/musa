// Conectores (servidores MCP), plugins e habilidades. Tudo passa pelo programa `muse` (execFile, sem shell),
// menos ligar e desligar um conector: o `muse mcp` não tem esse comando, então a chave `enabled` é gravada
// no settings.json do Muse. Nenhum valor de variável, cabeçalho ou chave sai daqui para a tela.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { findMuse } from "../muse.mjs";

const HIDDEN = "•••";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9:_./ -]{0,200}$/; // nunca começa com "-", para não virar opção
const SECRET_WORD = /key|token|secret|passw|pwd|auth|credential|bearer|cookie/i;
const KNOWN_SECRET = /\b(?:sk-|sk_|rk_|ghp_|gho_|ghs_|github_pat_|glpat-|xox[abprs]-|AIza|eyJ|npm_|sbp_|hf_)[A-Za-z0-9._-]{4,}/g;
const SCOPES = { user: "user", project: "project", bundled: "built-in", "built-in": "built-in", plugin: "plugin" };
const ACTIONS = { on: "enable", off: "disable", "user-invocable-only": "user-only" };

// ---------- esconder segredos ----------

const opaque = (value) => value.length >= 20 && /\d/.test(value) && /[A-Za-z]/.test(value) && /^[A-Za-z0-9_+=~-]+$/.test(value);

export function maskUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return HIDDEN;
  }
  const login = url.username || url.password ? `${HIDDEN}@` : "";
  const route = url.pathname.split("/").map((part) => (opaque(part) ? HIDDEN : part)).join("/");
  const query = [...url.searchParams.keys()].map((key) => `${key}=${HIDDEN}`).join("&");
  return `${url.protocol}//${login}${url.host}${route === "/" ? "" : route}${query && `?${query}`}`;
}

// Também mascara comandos que a pessoa vai autorizar: a máscara só cobre uma palavra literal, nunca um
// pedaço com |, ;, $ ou parênteses, para não esconder o que de fato vai rodar.
export function maskText(text) {
  const value = String(text ?? "");
  if (value.length >= 28 && opaque(value)) return HIDDEN;
  return value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'|;<>()`$&#]+/gi, maskUrl) // o que vem depois de & ou # fica à vista
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9_.~+\/=-]+/gi, `$1 ${HIDDEN}`)
    .replace(KNOWN_SECRET, HIDDEN)
    .replace(/\b([A-Za-z0-9_-]*(?:key|token|secret|passw(?:or)?d|pwd)[A-Za-z0-9_-]*)(=|:\s*)[A-Za-z0-9_.~+=-]+/gi, `$1$2${HIDDEN}`);
}

export function maskArgs(args = []) {
  return args.map((arg, i) => {
    const value = String(arg);
    const before = String(args[i - 1] ?? "");
    // Com espaço ou sinal de comando, o argumento pode ser um script inteiro: só as palavras secretas somem.
    if (!/^(-H|--header)$/.test(before) && /[\s;&|<>`$^()#]/.test(value)) return maskText(value);
    if (/^(-H|--header)$/.test(before)) return value.includes(":") ? `${value.slice(0, value.indexOf(":"))}: ${HIDDEN}` : HIDDEN;
    if (before.startsWith("-") && !before.includes("=") && SECRET_WORD.test(before) && !value.startsWith("-")) return HIDDEN;
    const pair = /^(-{0,2}[A-Za-z0-9_.-]+)=(.*)$/s.exec(value);
    if (pair) return SECRET_WORD.test(pair[1]) ? `${pair[1]}=${HIDDEN}` : `${pair[1]}=${maskText(pair[2])}`;
    return maskText(value);
  });
}

// ---------- ler o que veio do navegador ----------

/** Separa um comando em partes, respeitando aspas. A barra invertida é só parte do caminho do Windows. */
export function splitCommand(text) {
  const parts = [];
  let part = null;
  let quote = null;
  for (const char of String(text ?? "").trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else part += char;
    } else if (char === '"' || (char === "'" && (part === null || part.endsWith("=")))) {
      quote = char;
      part ??= "";
    } else if (/\s/.test(char)) {
      if (part !== null) parts.push(part);
      part = null;
    } else part = (part ?? "") + char;
  }
  if (quote) return null;
  if (part !== null) parts.push(part);
  return parts;
}

export default function (context) {
  const { UserError } = context;
  const logins = new Map(); // nome -> { child, state, url, message }
  let queue = Promise.resolve(); // o Muse grava o mesmo settings.json: uma mudança por vez

  // O Muse só lê conectores e plugins quando liga: depois de mudar, o próximo pedido vai a um Muse novo.
  const reread = () => context.hub.refreshConnectors();

  const fail = (message, status) => {
    throw new UserError(message, status);
  };
  const serial = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  // MUSE_WEB_MUSE_CLI serve para os testes usarem um `muse` de mentira.
  function command(args) {
    // Sempre caminho completo: só "muse" poderia rodar um arquivo plantado na pasta do projeto.
    const bin = process.env.MUSE_WEB_MUSE_CLI || findMuse() || path.join(context.data, "muse-nao-encontrado");
    return bin.endsWith(".mjs") ? [process.execPath, [bin, ...args]] : [bin, args];
  }

  const environment = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0" }); // o git não pode ficar esperando senha

  /** Pasta neutra, para os comandos gerais não pegarem arquivos de projeto nenhum. */
  async function neutral() {
    const folder = path.join(context.data, "conectores");
    await mkdir(folder, { recursive: true });
    return folder;
  }

  async function run(args, { cwd, timeout = 60_000 } = {}) {
    const [bin, argv] = command(args);
    const options = { cwd: cwd ?? (await neutral()), env: environment(), timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
    return new Promise((resolve) => {
      // `error.message` traz a linha de comando inteira, com os segredos: nunca usar nem registrar.
      execFile(bin, argv, options, (error, stdout, stderr) => {
        resolve({
          ok: !error, stdout: stdout ?? "", stderr: stderr ?? "",
          missing: error?.code === "ENOENT", slow: Boolean(error?.killed),
        });
      });
    });
  }

  function explain(result, secrets = []) {
    if (result.missing) return "Não achei o programa do Muse Code neste computador.";
    if (result.slow) return "O Muse demorou demais para responder. Tente de novo.";
    let code = "";
    let message = result.stderr.trim();
    try {
      const { error } = JSON.parse(result.stdout);
      ({ code, message } = error);
    } catch {
      // sem JSON: vale o que saiu no erro
    }
    if (/already exists/i.test(message)) return "Já existe um conector com esse nome. Remova o antigo ou use outro nome.";
    if (code === "skill-already-installed") return "Essa habilidade já está instalada.";
    if (code === "invalid-skill-package") return "A pasta não é uma habilidade válida (precisa ter um arquivo SKILL.md correto).";
    if (code === "provenance-missing") return "Essa habilidade foi copiada à mão; apague a pasta dela para tirar.";
    if (code === "unknown-plugin") return "Esse plugin não está mais instalado.";
    for (const secret of secrets) if (secret) message = message.split(secret).join(HIDDEN);
    const line = maskText(message.split("\n").find((l) => l.trim() && !l.startsWith("warning:")) ?? "").slice(0, 300);
    return line ? `O Muse recusou: ${line}` : "O Muse não conseguiu fazer isso.";
  }

  async function muse(args, options = {}) {
    const result = await run(args, options);
    if (!result.ok) fail(explain(result, options.secrets), 422);
    return result.stdout;
  }

  async function museJson(args, options) {
    const stdout = await muse([...args, "--json"], options);
    try {
      return JSON.parse(stdout);
    } catch {
      return fail("Não entendi a resposta do Muse. Ele pode ter mudado de versão.", 502);
    }
  }

  const confirmed = (body) => body?.confirmar === true || fail("Falta confirmar.");
  const validName = (name) => (typeof name === "string" && NAME.test(name) ? name
    : fail("Use um nome simples: letras sem acento, números, hífen ou sublinhado."));
  const validId = (id) => (typeof id === "string" && ID.test(id) && !id.includes("..") ? id : fail("Item inválido."));

  const hasFolder = (query) => Boolean(query?.get("sessionId") || query?.get("project"));
  const rootFor = async (query) => realpath(await context.rootFor(query)).catch((error) => {
    if (error instanceof UserError) throw error;
    return fail("A pasta do projeto não existe mais.", 404);
  });

  // ---------- conectores ----------

  const configDir = () => {
    const base = process.env.XDG_CONFIG_HOME;
    return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), ".config"), "muse");
  };

  async function servers(query) {
    const root = query && hasFolder(query) ? await rootFor(query) : null;
    const { servers: list = [] } = await museJson(["mcp", "list", ...(root ? [] : ["--user"])], root ? { cwd: root } : {});
    return list;
  }

  const serverView = (s) => ({
    name: s.name,
    enabled: s.enabled !== false,
    kind: s.url ? "endereco" : "programa",
    // O Muse já cobre parte dos segredos; a máscara daqui cobre o resto.
    address: s.url ? (s.url === "[REDACTED_URL]" ? "Endereço escondido (tem senha dentro)" : maskUrl(s.url)) : null,
    command: s.url ? null : maskArgs([s.command, ...(s.args ?? [])]).join(" "),
    secrets: [...Object.keys(s.env ?? {}), ...Object.keys(s.headers ?? {}), ...(Array.isArray(s.token) ? s.token : [])],
    project: s.source !== "user",
    auth: s.url && s.source === "user" ? s.auth ?? "none" : "none",
    login: publicLogin(s.name),
  });

  function readAdd(body) {
    const name = validName(body?.nome);
    const rows = (list) => (Array.isArray(list) ? list : []).filter((row) => row?.nome || row?.valor).map((row) => {
      const key = String(row.nome ?? "").trim();
      const value = String(row.valor ?? "");
      if (/[\0\r\n]/.test(value) || !value) fail(`Preencha o valor de "${key.slice(0, 40)}" (em uma linha só).`);
      return [key, value];
    });
    if (body.tipo === "endereco") {
      let url;
      try {
        url = new URL(String(body.endereco ?? "").trim());
      } catch {
        fail("Escreva o endereço completo, começando com https://.");
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") fail("O endereço precisa começar com https:// ou http://.");
      const headers = rows(body.cabecalhos);
      if (headers.some(([key]) => !/^[A-Za-z][A-Za-z0-9-]*$/.test(key))) fail("Nome de cabeçalho inválido.");
      const token = String(body.chave ?? "").trim();
      if (/[\0\r\n]/.test(token)) fail("A chave precisa estar em uma linha só.");
      if (token) headers.push(["Authorization", `Bearer ${token}`]);
      return {
        args: ["mcp", "add", name, "--url", url.href, ...headers.flatMap(([k, v]) => ["-H", `${k}: ${v}`]), "--user"],
        secrets: [...headers.map(([, v]) => v), token],
        summary: { name, kind: "endereco", address: maskUrl(url.href), secrets: headers.map(([k]) => k) },
      };
    }
    const parts = splitCommand(body.comando);
    if (!parts) fail("Há uma aspa sem par no comando.");
    if (!parts.length || !parts[0]) fail("Escreva o comando que liga o conector.");
    if (parts[0].startsWith("-")) fail("O comando precisa começar pelo nome do programa.");
    if (parts.some((p) => /[\0\r\n]/.test(p))) fail("Comando inválido.");
    const env = rows(body.variaveis);
    if (env.some(([key]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) fail("Nome de variável inválido (use letras, números e _).");
    return {
      args: ["mcp", "add", name, ...env.flatMap(([k, v]) => ["-e", `${k}=${v}`]), "--user", "--", ...parts],
      secrets: env.map(([, v]) => v),
      summary: { name, kind: "programa", parts: maskArgs(parts), secrets: env.map(([k]) => k) },
    };
  }

  async function ownServer(name) {
    validName(name);
    const found = (await servers()).find((s) => s.name === name && s.source === "user");
    return found ?? fail("Esse conector não está na sua configuração.", 404);
  }

  /** O `muse mcp` não liga nem desliga: muda só `mcpServers.<nome>.enabled` e confere se o Muse entendeu. */
  async function setEnabled(name, enabled) {
    const file = path.join(configDir(), "settings.json");
    let settings;
    try {
      settings = JSON.parse(await readFile(file, "utf8"));
    } catch {
      fail("Não consegui ler a configuração do Muse. Nada foi mudado.", 500);
    }
    if (!Object.hasOwn(settings.mcpServers ?? {}, name)) fail("Esse conector não está na sua configuração.", 404);
    settings.mcpServers[name].enabled = enabled;
    const temp = `${file}.muse-web-${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`);
    await rename(temp, file);
    if ((await ownServer(name)).enabled !== enabled) fail("O Muse não aceitou a mudança.", 502);
  }

  // ---------- entrada (OAuth) ----------

  function publicLogin(name) {
    const login = logins.get(name);
    return login ? { state: login.state, url: login.url, message: login.message } : null;
  }

  async function startLogin(name) {
    const server = await ownServer(name);
    if (!server.url) fail("Só conectores de endereço na internet têm entrada.");
    if (logins.get(name)?.state === "esperando") return publicLogin(name);
    // O Muse guarda o registro da primeira tentativa, preso à porta daquela vez, e na seguinte usa outra
    // porta: serviços que conferem o endereço inteiro (o Supabase) recusam. Sair apaga o registro.
    if (server.auth !== "logged-in") await run(["mcp", "logout", name]);
    const [bin, argv] = command(["mcp", "login", name]);
    const login = { state: "esperando", url: null, message: null };
    logins.set(name, login);
    const child = spawn(bin, argv, { cwd: await neutral(), env: environment(), windowsHide: true });
    login.child = child;
    let output = "";
    let pressed = false;
    const changed = () => context.emit({ type: "conectores:entrada", name });
    const finish = (state, message) => {
      if (login.state !== "esperando") return;
      clearTimeout(timer);
      Object.assign(login, { state, message, url: null });
      changed();
    };
    const timer = setTimeout(() => {
      finish("erro", "Passou o tempo para entrar. Clique em Entrar de novo.");
      child.kill();
    }, 5 * 60_000);
    const read = (chunk) => {
      output = (output + chunk).slice(-20_000);
      const url = /(https?:\/\/[^\s"'<>]+)[\s"'<>]/.exec(output)?.[1];
      if (url && !login.url) {
        login.url = url;
        changed();
      }
      if (!pressed && /Press Enter/i.test(output)) {
        pressed = true;
        child.stdin.write("\n"); // o Muse espera um Enter para abrir o navegador
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.stdin.on("error", () => {});
    child.on("error", () => finish("erro", "Não consegui abrir o programa do Muse Code."));
    child.on("close", (code) => {
      if (code === 0) {
        reread();
        return finish("ok", "Entrada feita.");
      }
      const last = maskText(output.trim().split("\n").pop() ?? "").slice(0, 300);
      finish("erro", last ? `A entrada não terminou: ${last}` : "A entrada não terminou.");
    });
    return publicLogin(name);
  }

  function stopLogin(name) {
    const login = logins.get(name);
    logins.delete(name);
    login?.child?.kill();
  }

  // ---------- habilidades ----------

  /** As que o `muse skills install` colocou: só essas o `uninstall` sabe tirar. */
  async function installedSkills() {
    try {
      return new Set(Object.keys(JSON.parse(await readFile(path.join(configDir(), "skills", ".muse", "lock.json"), "utf8")).skills));
    } catch {
      return new Set();
    }
  }

  async function skills(query) {
    const root = hasFolder(query) ? await rootFor(query) : null;
    // --trust-workspace aqui só faz as habilidades do projeto aparecerem na lista; não grava confiança.
    const args = ["skills", "list", ...(root ? ["--workspace", root, "--trust-workspace"] : [])];
    const { skills: list = [] } = await museJson(args, root ? { cwd: root } : {});
    return { list, root };
  }

  async function skillsView(query) {
    const [{ list }, installed] = await Promise.all([skills(query), installedSkills()]);
    return {
      habilidades: list.map((s) => ({
        id: s.id,
        name: s.display_name ?? s.name,
        description: s.short_description ?? s.description ?? "",
        scope: s.scope,
        activation: s.activation,
        fromClaude: /[\\/]\.claude[\\/]/.test(s.path ?? "") && s.scope === "user",
        removable: s.scope === "user" && installed.has(s.id),
      })),
    };
  }

  async function setSkill(body, query) {
    const id = validId(body?.id);
    if (!Object.hasOwn(ACTIONS, body.modo)) fail("Opção inválida.");
    const { list, root } = await skills(query);
    const skill = list.find((s) => s.id === id && s.scope === body.scope);
    if (!skill || !Object.hasOwn(SCOPES, skill.scope)) fail("Essa habilidade não existe mais.", 404);
    const workspace = skill.scope === "project" && root ? ["--workspace", root, "--trust-workspace"] : [];
    await muse(["skills", ACTIONS[body.modo], id, "--scope", SCOPES[skill.scope], ...workspace, "--json"], workspace.length ? { cwd: root } : {});
    return {};
  }

  // ---------- pastas de onde instalar ----------

  const MANIFESTS = [".muse-plugin", ".claude-plugin", ".codex-plugin"];

  /** Só pastas dentro de um projeto da lista (ou da conversa aberta), conferidas com realpath. */
  async function insideProject(query, relative) {
    const root = await rootFor(query);
    const target = await realpath(path.resolve(root, String(relative ?? ""))).catch(() => fail("Essa pasta não existe.", 404));
    const step = path.relative(root, target);
    if (step === ".." || step.startsWith(`..${path.sep}`) || path.isAbsolute(step)) fail("A pasta precisa estar dentro do projeto.", 403);
    return target;
  }

  async function findPackages(query) {
    const root = await rootFor(query);
    const found = [];
    let seen = 0;
    async function walk(folder, depth) {
      if (seen++ > 1500 || found.length >= 100) return;
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      const relative = path.relative(root, folder).split(path.sep).join("/");
      const add = (kind) => found.push({ folder: relative, kind });
      if (entries.some((e) => e.isFile() && e.name === "SKILL.md")) add("habilidade");
      for (const manifest of MANIFESTS) {
        if (!entries.some((e) => e.isDirectory() && e.name === manifest)) continue;
        const inside = await readdir(path.join(folder, manifest)).catch(() => []);
        if (inside.includes("plugin.json") && !found.some((f) => f.folder === relative && f.kind === "plugin")) add("plugin");
        if (inside.includes("marketplace.json")) add("loja");
      }
      if (depth >= 4) return;
      for (const entry of entries) {
        // Atalhos para outras pastas ficam de fora: Dirent não os conta como pasta.
        if (!entry.isDirectory() || [".git", "node_modules", ...MANIFESTS].includes(entry.name)) continue;
        await walk(path.join(folder, entry.name), depth + 1);
      }
    }
    await walk(root, 0);
    return { itens: found };
  }

  // ---------- plugins ----------

  const installedPlugins = async () => (await museJson(["plugins", "list"])).plugins ?? [];

  async function ownPlugin(id) {
    validId(id);
    const found = (await installedPlugins()).find((p) => p.record.id === id);
    return found ?? fail("Esse plugin não está mais instalado.", 404);
  }

  /** O que o plugin quer rodar no computador, e se a pessoa já autorizou. */
  async function runtime(id) {
    const info = await museJson(["plugins", "inspect", id]);
    const { hooks = [], mcp_servers: mcp = [] } = info.plugin?.capabilities ?? {};
    return (info.runtime_capabilities ?? []).map(({ candidate, status }) => {
      const hook = candidate.kind === "hook" ? hooks.find((h) => h.id === candidate.capability_id) : null;
      const server = candidate.kind === "mcp_server" ? mcp.find((s) => s.id === candidate.capability_id) : null;
      const what = hook
        ? maskText(hook.shell_command ?? maskArgs(hook.command).join(" "))
        : server?.url ? maskUrl(server.url) : maskArgs(server?.command ?? []).join(" ");
      return {
        id: candidate.stable_id,
        hash: candidate.definition_hash,
        kind: hook ? `Roda sozinho (${hook.event})` : server ? "Conector" : candidate.kind,
        what: what || candidate.capability_id,
        status,
      };
    });
  }

  async function pluginsView() {
    const [installed, available, stores] = await Promise.all([
      installedPlugins(),
      museJson(["plugins", "list", "--available"]),
      museJson(["plugins", "marketplace", "list"]),
    ]);
    const plugins = [];
    for (const { record, plugin, valid, warning } of installed) {
      const caps = plugin?.capabilities ?? {};
      const count = (key) => caps[key]?.length ?? 0;
      const runs = count("hooks") + count("mcp_servers") > 0;
      plugins.push({
        id: record.id,
        name: record.display_name ?? record.id,
        version: record.version,
        description: record.description ?? "",
        enabled: record.enabled !== false,
        broken: valid === false,
        warning: warning && !runs ? maskText(warning) : null,
        counts: { skills: count("skills"), commands: count("commands"), hooks: count("hooks"), connectors: count("mcp_servers") },
        runs: runs ? await runtime(record.id).catch(() => []) : [],
      });
    }
    return {
      plugins,
      disponiveis: (available.available ?? []).map((p) => ({
        name: p.name,
        marketplace: p.marketplace,
        version: p.version ?? "",
        description: p.description ?? "",
        installed: plugins.some((x) => x.id === p.name),
      })),
      lojas: (stores.marketplaces ?? []).map((m) => ({
        name: m.name,
        count: m.plugin_count ?? 0,
        source: maskText(String(m.source?.path ?? m.source?.url ?? m.source?.kind ?? "").replace(/^\\\\\?\\/, "")),
      })),
    };
  }

  async function installPlugin(body, query) {
    confirmed(body);
    let target;
    if (body.loja !== undefined) target = `${validId(body.nome)}@${validName(body.loja)}`;
    else target = await insideProject(query, body.pasta);
    const result = await museJson(["plugins", "install", target], { timeout: 180_000 });
    reread();
    return { id: result.installed?.id ?? null };
  }

  async function approvePlugin(body) {
    confirmed(body);
    await ownPlugin(body.id);
    const now = await runtime(body.id);
    const seen = new Set(Array.isArray(body.vistos) ? body.vistos : []);
    // Autoriza exatamente o que apareceu na tela: se o plugin mudou nesse meio tempo, mostra de novo.
    if (!now.length || now.some((item) => !seen.has(item.hash))) fail("O plugin mudou. Confira a lista de novo.", 409);
    await muse(["plugins", "approve", body.id, "--json"]);
    reread();
    return {};
  }

  async function addStore(body, query) {
    confirmed(body);
    const name = validName(body.nome);
    let source = String(body.origem ?? "").trim();
    if (body.pasta !== undefined) source = await insideProject(query, body.pasta);
    else if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(source)) {
      let url = null;
      try {
        url = new URL(source);
      } catch {
        // cai na mensagem abaixo
      }
      if (url?.protocol !== "https:") fail("Use o formato dono/repositorio do GitHub ou um endereço https://.");
      source = url.href;
    }
    await museJson(["plugins", "marketplace", "add", name, source], { timeout: 180_000 });
    return {};
  }

  // ---------- rotas ----------

  return {
    routes: {
      "GET /api/conectores/mcp": async (_, query) => {
        const conectores = (await servers(query)).map(serverView);
        // O Muse só lê o .mcp.json de pasta confiável, e a lista não avisa quando deixa de fora.
        const ignored = hasFolder(query) && !conectores.some((c) => c.project) && existsSync(path.join(await rootFor(query), ".mcp.json"));
        return { conectores, projetoIgnorado: ignored };
      },

      // Sem `confirmar`, só devolve o que seria adicionado, para a pessoa conferir.
      "POST /api/conectores/mcp/adicionar": (body) => serial(async () => {
        const add = readAdd(body);
        if (body.confirmar !== true) return { resumo: add.summary };
        await muse(add.args, { secrets: add.secrets });
        reread();
        return { adicionado: add.summary.name };
      }),
      "POST /api/conectores/mcp/remover": (body) => serial(async () => {
        confirmed(body);
        const { name } = await ownServer(body.nome);
        stopLogin(name);
        await muse(["mcp", "remove", name, "--user"]);
        reread();
        return {};
      }),
      "POST /api/conectores/mcp/ligar": (body) => serial(async () => {
        if (typeof body.ligado !== "boolean") fail("Opção inválida.");
        await setEnabled((await ownServer(body.nome)).name, body.ligado);
        reread();
        return {};
      }),
      "POST /api/conectores/mcp/entrar": (body) => serial(async () => ({ login: await startLogin(body.nome) })),
      "POST /api/conectores/mcp/cancelar-entrada": async (body) => {
        stopLogin(validName(body.nome));
        return {};
      },
      "POST /api/conectores/mcp/sair": (body) => serial(async () => {
        const { name } = await ownServer(body.nome);
        stopLogin(name);
        await muse(["mcp", "logout", name]);
        reread();
        return {};
      }),

      "GET /api/conectores/habilidades": (_, query) => skillsView(query),
      "POST /api/conectores/habilidades/ativar": (body, query) => serial(() => setSkill(body, query)),
      "POST /api/conectores/habilidades/instalar": (body, query) => serial(async () => {
        confirmed(body);
        const folder = await insideProject(query, body.pasta);
        const result = await museJson(["skills", "install", folder], { timeout: 180_000 });
        return { id: result.installed?.id ?? null };
      }),
      "POST /api/conectores/habilidades/remover": (body) => serial(async () => {
        confirmed(body);
        const id = validId(body.id);
        if (!(await installedSkills()).has(id)) fail("Essa habilidade não foi instalada por aqui.", 404);
        await muse(["skills", "uninstall", id, "--json"]);
        return {};
      }),

      "GET /api/conectores/pastas": (_, query) => findPackages(query),

      "GET /api/conectores/plugins": () => pluginsView(),
      "POST /api/conectores/plugins/instalar": (body, query) => serial(() => installPlugin(body, query)),
      "POST /api/conectores/plugins/ligar": (body) => serial(async () => {
        if (typeof body.ligado !== "boolean") fail("Opção inválida.");
        await ownPlugin(body.id);
        await muse(["plugins", body.ligado ? "enable" : "disable", body.id, "--json"]);
        reread();
        return {};
      }),
      "POST /api/conectores/plugins/atualizar": (body) => serial(async () => {
        confirmed(body);
        await ownPlugin(body.id);
        await muse(["plugins", "update", body.id, "--json"], { timeout: 180_000 });
        reread();
        return {};
      }),
      "POST /api/conectores/plugins/remover": (body) => serial(async () => {
        confirmed(body);
        await ownPlugin(body.id);
        await muse(["plugins", "remove", body.id, "--json"]);
        reread();
        return {};
      }),
      "POST /api/conectores/plugins/autorizar": (body) => serial(() => approvePlugin(body)),
      "POST /api/conectores/plugins/recusar": (body) => serial(async () => {
        await ownPlugin(body.id);
        await muse(["plugins", "reject", body.id, "--json"]);
        reread();
        return {};
      }),
      "POST /api/conectores/lojas/adicionar": (body, query) => serial(() => addStore(body, query)),
      "POST /api/conectores/lojas/atualizar": (body) => serial(async () => {
        await muse(["plugins", "marketplace", "update", validName(body.nome), "--json"], { timeout: 180_000 });
        return {};
      }),
      "POST /api/conectores/lojas/remover": (body) => serial(async () => {
        confirmed(body);
        await muse(["plugins", "marketplace", "remove", validName(body.nome), "--json"]);
        return {};
      }),
    },
    close: async () => {
      for (const name of [...logins.keys()]) stopLogin(name);
    },
  };
}
