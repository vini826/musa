// Mudar o próprio programa com segurança. O Muse trabalha na "oficina" (uma cópia do código em
// ~/.muse-web/oficina); instalar só acontece com o clique da pessoa num cartão, depois de a versão nova
// subir num teste, e a versão anterior fica guardada (voltar-versao.mjs). Nada aqui roda pelo segredo do
// conector: as rotas pedem o cookie, e o Muse só consegue abrir o cartão (recursos/programa.mjs).
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rememberProject, setPref } from "../projects.mjs";
import { hashOf, inside, listVersions, readOrNull, replaceFile, saveVersion, stampOf, undoLast } from "../voltar-versao.mjs";
import { executable } from "./programa.mjs";
import { enter, entryUrl, readKey } from "../chave.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
const RESTART = 75; // o programa (programa/main.mjs) entende este código de saída como "reinicie o servidor"
const FOLDERS = ["public", "recursos", "mcp"];
const ROOT_SKIP = new Set(["voltar-versao.mjs", "checar-aprovacao.mjs"]);
const TYPES = /\.(m?js|css|html|json|svg|png|ico)$/i;
const DEPENDENCIES = ["package.json", "package-lock.json"];
const PROTECTED = ["programa", "instalar.ps1", "Muse Web.cmd", "voltar-versao.mjs"];
// Os da tela entram na lista porque é neles que os cartões são desenhados e respondidos.
const SENSITIVE = /^(server\.mjs|chave\.mjs|muse\.mjs|projects\.mjs|mcp\/|recursos\/(atualizacao|programa|conectores|tarefas|terminal)\.mjs|public\/(app|base|transcript|extensoes)\.js|public\/recursos\/(atualizacao|programa|conversas)\.js)/i;
const IMAGE = /\.(png|ico)$/i;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_DIFF = 600_000; // o que não couber no cartão não é instalado
const KEEP = 10;

const NOTE = "(Oficina: cópia do código da Musa, separada da instalada. Mude só aqui, sem rodar instaladores nem fazer push; package.json, programa/, instalar.ps1 e voltar-versao.mjs não entram. Leia o CLAUDE.md, fale simples, confira o que fez e termine chamando pedir_instalacao com um resumo.)";

// Confere, sem executar nada, se os módulos da tela se encaixam (arquivo que falta, nome que não existe).
const LINKER = `
import vm from "node:vm";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
const root = process.argv[1];
const seen = new Map();
const load = (url) => {
  if (!seen.has(url)) {
    const file = path.join(root, url);
    if (!existsSync(file)) throw new Error("Falta o arquivo public" + url);
    seen.set(url, new vm.SourceTextModule(readFileSync(file, "utf8"), { identifier: url }));
  }
  return seen.get(url);
};
const extra = existsSync(path.join(root, "recursos")) ? readdirSync(path.join(root, "recursos")) : [];
for (const url of ["/app.js", ...extra.filter((n) => n.endsWith(".js")).map((n) => "/recursos/" + n)]) {
  const module = load(url);
  if (module.status === "unlinked") await module.link((spec, from) => load(new URL(spec, "http://x" + from.identifier).pathname));
}
console.log(JSON.stringify([...seen.keys()]));
`;

const findGit = () => (process.env.PATH ?? "").split(path.delimiter)
  .filter((dir) => path.isAbsolute(dir))
  .map((dir) => path.join(dir, WIN ? "git.exe" : "git"))
  .find((file) => existsSync(file));

const findEdge = () => process.env.MUSE_WEB_BROWSER || [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
  .filter(Boolean)
  .map((dir) => path.join(dir, "Microsoft", "Edge", "Application", "msedge.exe"))
  .find((file) => existsSync(file));

const run = (command, args, options = {}) => new Promise((resolve) => {
  execFile(command, args, { timeout: 60_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...options },
    (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr }));
});

/** Para comparar: fim de linha do Windows não conta como mudança. */
const normalized = (content) => (content.includes(0) ? content : Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
const sameContent = (a, b) => (a && b ? normalized(a).equals(normalized(b)) : !a && !b);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const remove = (target) => rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

export default function atualizacao(context) {
  const { hub, UserError, data } = context;
  const install = path.resolve(process.env.MUSE_WEB_INSTALACAO || path.join(HERE, ".."));
  const workshop = path.resolve(process.env.MUSE_WEB_OFICINA || path.join(data, "oficina"));
  const versions = path.resolve(process.env.MUSE_WEB_VERSOES || path.join(data, "versoes"));
  const STATE = path.join(data, "oficina.json");
  const autoRestart = Boolean(process.send && process.env.MUSA_REINICIA);
  let proposal = null; // um cartão de instalação por vez; o conteúdo fica na memória, fora do alcance do Muse
  let working = false;

  const fail = (message, status = 409) => {
    throw new UserError(message, status);
  };
  const changed = () => context.emit({ type: "atualizacao:mudou" });

  async function exclusive(work) {
    if (working) fail("Espere: já há uma operação desta em andamento.");
    working = true;
    try {
      return await work();
    } finally {
      working = false;
    }
  }

  // ---------- os arquivos que esta via troca ----------

  async function walk(root, name, files) {
    const base = path.posix.basename(name);
    if (base === "node_modules" || base.startsWith(".") || base.endsWith(".novo")) return files;
    const full = path.join(root, name);
    const info = await lstat(full).catch(() => null);
    if (!info) return files;
    if (info.isSymbolicLink()) fail(`Há um atalho em ${name}, e atalhos não são instalados. Apague e tente de novo.`);
    if (info.isDirectory()) {
      for (const child of await readdir(full)) await walk(root, `${name}/${child}`, files);
    } else {
      if (info.size > MAX_FILE) fail(`O arquivo ${name} é grande demais para entrar por aqui.`);
      files.set(name, await readFile(full));
    }
    return files;
  }

  /** JS, CSS, HTML e imagens do programa: os `.mjs` da raiz e as pastas public, recursos e mcp. */
  async function swappable(root) {
    const files = new Map();
    for (const name of await readdir(root)) {
      if (name.endsWith(".mjs") && !ROOT_SKIP.has(name)) await walk(root, name, files);
    }
    for (const folder of FOLDERS) await walk(root, folder, files);
    return files;
  }

  async function fingerprint(root) {
    const files = await swappable(root);
    for (const name of DEPENDENCIES) {
      const content = await readOrNull(path.join(root, name));
      if (content) files.set(name, content);
    }
    const list = [...files].map(([name, content]) => [name, hashOf(normalized(content))]).sort(([a], [b]) => (a < b ? -1 : 1));
    return hashOf(JSON.stringify(list));
  }

  async function protectedFiles(root) {
    const files = new Map();
    for (const name of PROTECTED) await walk(root, name, files);
    return Object.fromEntries([...files].map(([name, content]) => [name, hashOf(normalized(content))]));
  }

  // ---------- a oficina ----------

  const loadState = async () => {
    try {
      return JSON.parse(await readFile(STATE, "utf8"));
    } catch {
      return null;
    }
  };
  const saveState = (state) => replaceFile(STATE, JSON.stringify(state, null, 2));
  const knows = (state, print) => Boolean(state) && [state.impressao, ...state.anteriores].includes(print);

  /** O código de origem, anotado pelos instaladores em origem.json. */
  async function origin() {
    let folder = process.env.MUSE_WEB_ORIGEM;
    if (!folder) {
      try {
        // O PowerShell grava com marca de ordem de bytes no começo, que o JSON não aceita.
        folder = JSON.parse((await readFile(path.join(install, "origem.json"), "utf8")).replace(/^\uFEFF/, "")).pasta;
      } catch {
        return null;
      }
    }
    const usable = typeof folder === "string" && path.isAbsolute(folder)
      && existsSync(path.join(folder, ".git")) && existsSync(path.join(folder, "server.mjs"));
    return usable ? folder : null;
  }

  function assertInstalled() {
    if (existsSync(path.join(install, ".git"))) {
      fail("Esta Musa está rodando direto do código de origem, e não de uma cópia instalada. Aqui não há o que instalar: mude o código e reinicie.");
    }
  }

  /** Deixa o código da pasta igual ao instalado. Só mexe em arquivos: não roda nada que esteja nela. */
  async function matchInstalled(folder, extras = []) {
    for (const name of (await swappable(folder)).keys()) await rm(path.join(folder, name), { force: true });
    for (const [name, content] of await swappable(install)) await replaceFile(path.join(folder, name), content);
    for (const name of [...DEPENDENCIES, "voltar-versao.mjs", ...extras]) {
      const content = await readOrNull(path.join(install, name));
      if (content) await replaceFile(path.join(folder, name), content);
    }
  }

  /**
   * Cópia do código de origem (com histórico, testes e guias) com os arquivos instalados por cima: assim a
   * oficina parte do que está rodando, e instalar nunca desfaz por engano algo que a origem ainda não tem.
   */
  async function createWorkshop(git) {
    const fresh = `${workshop}-nova`;
    await remove(fresh);
    await mkdir(path.dirname(fresh), { recursive: true });
    const env = { ...process.env, GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0" };
    const source = await origin();
    const cloned = Boolean(source)
      && (await run(git, ["-c", "core.autocrlf=false", "clone", "--quiet", "--no-hardlinks", "--", source, fresh], { env })).code === 0;
    if (!cloned) {
      await remove(fresh);
      await mkdir(fresh, { recursive: true });
      await run(git, ["init", "--quiet"], { cwd: fresh, env });
      await writeFile(path.join(fresh, ".gitignore"), "node_modules/\n");
      await writeFile(path.join(fresh, ".gitattributes"), "* text=auto eol=lf\n");
    }
    await matchInstalled(fresh, cloned ? [] : ["README.md", "instalar.ps1", "Muse Web.cmd", "checar-aprovacao.mjs"]);
    // Sem "origin", um push por engano não chega ao código de origem. O commit marca o ponto de partida.
    await run(git, ["remote", "remove", "origin"], { cwd: fresh, env });
    await run(git, ["add", "-A"], { cwd: fresh, env });
    await run(git, ["-c", "user.name=Musa", "-c", "user.email=musa@localhost", "commit", "--quiet", "-m", "Versão instalada"], { cwd: fresh, env });
    await rename(fresh, workshop);
    return cloned;
  }

  async function openWorkshop() {
    assertInstalled();
    const git = findGit() ?? fail("Preciso do Git para montar a oficina. Instale com: winget install Git.Git", 500);
    const print = await fingerprint(install);
    if (existsSync(path.join(workshop, "server.mjs")) && knows(await loadState(), print)) return { nova: false };
    if (!existsSync(path.join(workshop, "server.mjs"))) {
      if (existsSync(workshop)) await rename(workshop, `${workshop}-antiga-${stamp()}`);
      const comOrigem = await createWorkshop(git);
      await saveState({ impressao: print, anteriores: [], protegidos: await protectedFiles(workshop) });
      return { nova: true, comOrigem };
    }
    // O programa mudou por fora: guarda uma cópia do que havia e atualiza no lugar (uma conversa aberta
    // segura a pasta, e o Windows não deixa trocá-la de nome).
    if (hub.busyIn(workshop)) fail("O Muse está trabalhando na oficina. Espere terminar ou pare com Esc.");
    const antiga = `${workshop}-antiga-${stamp()}`;
    await cp(workshop, antiga, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
    await matchInstalled(workshop);
    await saveState({ impressao: print, anteriores: [], protegidos: await protectedFiles(workshop) });
    return { nova: true, antiga };
  }

  /** Abre a oficina numa conversa nova, no modo que pergunta, e manda o pedido. */
  async function start({ pedido, de }) {
    const text = String(pedido ?? "").trim();
    if (!text) fail("Diga o que mudar no programa.", 400);
    if (text.length > 4000) fail("O pedido está grande demais.", 400);
    const opened = await openWorkshop();
    const folder = await realpath(workshop);
    await rememberProject(folder);
    // Só libera sozinho se não houver nada que rode sem pedir; senão a pessoa vê a lista na faixa de liberar.
    if (!(await executable(folder)).hash) {
      await context.route("POST /api/programa/liberar", { project: folder }).catch((error) => console.error("Oficina:", error.message));
    }
    const view = await hub.start({ workspaceRoot: folder, approvalMode: "promptUnmatched" });
    await setPref(view.sessionId, { name: `Oficina: ${text.split("\n")[0]}`.slice(0, 80) });
    context.emit({ type: "sessions" });
    await hub.send(view.sessionId, { text: `${text}\n\n${NOTE}` });
    context.emit({ type: "atualizacao:abrir", sessionId: view.sessionId, de: typeof de === "string" ? de : null });
    const kept = opened.antiga ? ` A oficina anterior ficou guardada em ${opened.antiga}.` : "";
    return { sessionId: view.sessionId, pasta: folder, mensagem: `Oficina aberta numa conversa nova.${kept}` };
  }

  // ---------- a proposta ----------

  async function difference(git, folder, before, after) {
    await writeFile(path.join(folder, "antes"), normalized(before ?? Buffer.alloc(0)));
    await writeFile(path.join(folder, "depois"), normalized(after ?? Buffer.alloc(0)));
    // --text: código nunca vira "arquivo binário". Sem a configuração do Git da pessoa, que poderia mudar o desenho.
    const env = { ...process.env, GIT_CONFIG_GLOBAL: WIN ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const result = await run(git, ["diff", "--no-index", "--text", "--no-color", "--no-ext-diff", "--no-textconv", "--", "antes", "depois"], { cwd: folder, env });
    if (result.code !== 0 && result.code !== 1) fail("Não consegui comparar os arquivos.", 500);
    const at = result.stdout.indexOf("\n@@");
    const diff = at < 0 ? "" : result.stdout.slice(at + 1);
    const lines = diff.split("\n");
    return {
      diff,
      mais: lines.filter((line) => line.startsWith("+")).length, menos: lines.filter((line) => line.startsWith("-")).length,
    };
  }

  const publicProposal = () => proposal && {
    id: proposal.id, sessionId: proposal.sessionId, resumo: proposal.resumo, estado: proposal.estado, mensagem: proposal.mensagem,
    avisos: proposal.avisos, arquivos: proposal.changes.map(({ antes, depois, diff, ...file }) => file),
  };

  async function propose({ sessionId, resumo }) {
    assertInstalled();
    if (working) fail("Há uma instalação em andamento. Espere terminar.");
    const git = findGit() ?? fail("Preciso do Git para mostrar as mudanças.", 500);
    const state = await loadState();
    if (!state || !existsSync(path.join(workshop, "server.mjs"))) fail("A oficina ainda não foi aberta. Use pedir_oficina primeiro.");
    const print = await fingerprint(install);
    if (!knows(state, print)) {
      fail("O programa foi atualizado depois que a oficina foi aberta, e instalar agora desfaria a atualização. Abra a oficina de novo; o que foi feito fica guardado ao lado.");
    }

    const blocked = [];
    for (const name of DEPENDENCIES) {
      const [ours, theirs] = await Promise.all([readOrNull(path.join(workshop, name)), readOrNull(path.join(install, name))]);
      if (!sameContent(ours, theirs)) blocked.push(name);
    }
    const now = await protectedFiles(workshop);
    for (const name of new Set([...Object.keys(now), ...Object.keys(state.protegidos)])) {
      if (now[name] !== state.protegidos[name]) blocked.push(name);
    }
    if (blocked.length) {
      fail(`Isto não entra por aqui: ${blocked.join(", ")}. Dependências (package.json), a janela do programa (programa/) e os instaladores só mudam com o instalador, por quem cuida do código. Desfaça essas partes na oficina e proponha de novo.`);
    }

    const current = await swappable(install);
    const next = await swappable(workshop);
    const changes = [];
    for (const name of [...new Set([...current.keys(), ...next.keys()])].sort()) {
      const antes = current.get(name) ?? null;
      const depois = next.get(name) ?? null;
      if (sameContent(antes, depois)) continue;
      if (depois && !TYPES.test(name)) fail(`O arquivo ${name} não é código nem imagem do programa, e não entra por aqui. Tire-o da oficina.`);
      if (depois?.includes(0) && !IMAGE.test(name)) fail(`O arquivo ${name} tem bytes que não são texto, e não dá para mostrar à pessoa o que ele faz. Tire esses bytes.`);
      changes.push({ caminho: name, tipo: !antes ? "novo" : !depois ? "apagado" : "mudado", antes, depois, sensivel: SENSITIVE.test(name) });
    }
    if (!changes.length) fail("A oficina não tem nenhuma diferença em relação ao programa instalado.");
    // No Windows "Server.mjs" e "server.mjs" são o mesmo arquivo: trocar um apagaria o outro.
    if (new Set(changes.map((c) => c.caminho.toLowerCase())).size !== changes.length) {
      fail("Há arquivos que só diferem por maiúsculas e minúsculas. Mantenha o nome que o arquivo já tinha.");
    }

    const temp = await mkdtemp(path.join(tmpdir(), "musa-diff-"));
    try {
      for (const change of changes) {
        if (IMAGE.test(change.caminho)) {
          Object.assign(change, { diff: "Imagem: não dá para mostrar como texto.", mais: 0, menos: 0 });
          continue;
        }
        Object.assign(change, await difference(git, temp, change.antes, change.depois));
        if (change.diff.length > MAX_DIFF) fail(`A mudança em ${change.caminho} é grande demais para mostrar inteira à pessoa. Faça em partes menores, instalando uma de cada vez.`);
      }
    } finally {
      await remove(temp);
    }
    // Um cartão não é trocado por outro enquanto a pessoa lê: o que ela conferiu é o que o botão instala.
    const conversation = typeof sessionId === "string" ? sessionId : null;
    const identity = hashOf(JSON.stringify(changes.map((c) => [c.caminho, hashOf(c.depois)])));
    if (proposal?.estado === "esperando" && proposal.sessionId === conversation) {
      if (proposal.identity === identity) return { texto: "Esta mudança já está num cartão esperando a pessoa.", proposta: publicProposal() };
      fail("Já há um cartão de instalação esperando a pessoa. Peça a ela para Recusar aquele cartão; depois proponha a versão nova.");
    }

    const sensitive = changes.filter((c) => c.sensivel).map((c) => c.caminho);
    const avisos = [
      "Ao instalar, este código novo passa a rodar no seu computador, com as suas permissões, toda vez que a Musa abrir. Se não entender as mudanças, não instale sem pedir ajuda.",
      "O resumo foi escrito pelo Muse. O que vale são as mudanças.",
      "Antes de trocar, a versão nova é ligada num teste (o que já roda o código novo). O teste mostra se ela abre, não se é segura.",
      sensitive.length && `Atenção: mexe em partes que cuidam das aprovações e das proteções (${sensitive.join(", ")}).`,
      "A versão atual fica guardada. Para voltar: ícone perto do relógio, “Voltar à versão anterior”, ou o arquivo “Voltar à versão anterior” na pasta .muse-web.",
    ].filter(Boolean);

    proposal = {
      id: randomBytes(12).toString("hex"), sessionId: conversation, identity,
      resumo: String(resumo ?? "").trim().slice(0, 2000) || "Sem resumo.", estado: "esperando", mensagem: null,
      impressao: print, avisos, changes,
    };
    changed();
    return { texto: "O cartão de instalação apareceu na conversa. Nada foi instalado ainda: a pessoa decide clicando. Diga a ela, em uma frase, para conferir o cartão, e encerre a resposta.", proposta: publicProposal() };
  }

  // ---------- o teste da versão nova ----------

  const freePort = () => new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

  /** Abre a tela de teste num Edge sem tela e anota os erros que impediriam de usar. Sem Edge, não confere. */
  async function inBrowser(url, temp) {
    const edge = findEdge();
    if (!edge || !globalThis.WebSocket) return null;
    const profile = path.join(temp, "edge");
    const child = spawn(edge, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: "ignore" });
    child.on("error", () => {});
    let socket;
    try {
      let port;
      for (let i = 0; !port && i < 150; i += 1) {
        await sleep(100);
        port = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").then((t) => t.split("\n")[0], () => undefined);
      }
      let target;
      for (let i = 0; port && !target && i < 50; i += 1) {
        target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
        if (!target) await sleep(100);
      }
      if (!target) return null;
      socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      const errors = [];
      const waiting = new Map();
      let next = 0;
      socket.onmessage = ({ data: raw }) => {
        const message = JSON.parse(raw);
        if (message.id) return waiting.get(message.id)?.(message.result);
        const { exceptionDetails, type, args } = message.params ?? {};
        if (message.method === "Runtime.exceptionThrown") errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
        if (message.method === "Runtime.consoleAPICalled" && type === "error") {
          const text = args.map((a) => a.value ?? a.description).join(" ");
          if (text.startsWith("Recurso ")) errors.push(text); // uma parte da tela não carregou
        }
      };
      const send = (method, params = {}) => new Promise((resolve) => {
        next += 1;
        waiting.set(next, resolve);
        setTimeout(() => resolve(undefined), 10_000).unref();
        socket.send(JSON.stringify({ id: next, method, params }));
      });
      await send("Runtime.enable");
      await send("Page.enable");
      await send("Page.navigate", { url });
      const ready = "document.readyState === 'complete' && Boolean(document.querySelector('#input'))";
      let shown = false;
      for (let i = 0; !shown && !errors.length && i < 80; i += 1) {
        await sleep(100);
        shown = (await send("Runtime.evaluate", { expression: ready, returnByValue: true }))?.result?.value === true;
      }
      await sleep(2000); // os recursos carregam depois da tela
      if (errors.length) return `A tela nova deu erro ao abrir: ${errors[0].slice(0, 600)}`;
      return shown ? null : "A tela nova não mostrou a caixa de mensagem.";
    } finally {
      socket?.close();
      child.kill();
    }
  }

  /** Liga a versão nova numa porta temporária, em modo echo e com dados à parte. Devolve o problema ou null. */
  async function trial(changes) {
    // Dentro da instalação, a cópia enxerga as dependências que já estão lá, sem copiar nada delas.
    const folder = path.join(install, `.ensaio-${randomBytes(4).toString("hex")}`);
    const temp = await mkdtemp(path.join(tmpdir(), "musa-ensaio-"));
    let child;
    try {
      const files = await swappable(install);
      for (const { caminho, depois } of changes) {
        if (depois) files.set(caminho, depois);
        else files.delete(caminho);
      }
      for (const [name, content] of files) await replaceFile(path.join(folder, name), content);
      for (const name of [...DEPENDENCIES, "voltar-versao.mjs", "origem.json"]) {
        const content = await readOrNull(path.join(install, name));
        if (content) await replaceFile(path.join(folder, name), content);
      }

      for (const { caminho, depois } of changes) {
        if (!depois || !/\.m?js$/i.test(caminho)) continue;
        const checked = await run(process.execPath, ["--check", path.join(folder, caminho)]);
        if (checked.code !== 0) return `Há um erro de escrita no código de ${caminho}: ${/\w*Error:.*/.exec(checked.stderr)?.[0] ?? ""}`;
      }
      const linked = await run(process.execPath, ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", LINKER, path.join(folder, "public")]);
      if (linked.code !== 0) return `Os arquivos da tela não se encaixam: ${/\w*Error:.*/.exec(linked.stderr)?.[0] ?? linked.stderr.slice(-600)}`;

      const port = await freePort();
      const home = path.join(temp, "casa");
      await mkdir(home, { recursive: true });
      const env = {
        ...process.env, PORT: String(port), MUSE_WEB_PROVIDER: "echo", MUSE_WEB_DATA: path.join(temp, "dados"),
        XDG_DATA_HOME: path.join(temp, "xdg-data"), XDG_CONFIG_HOME: path.join(temp, "xdg-config"),
        XDG_CACHE_HOME: path.join(temp, "xdg-cache"), XDG_STATE_HOME: path.join(temp, "xdg-state"), USERPROFILE: home, HOME: home,
      };
      for (const key of ["MUSA_REINICIA", "MUSE_WEB_INSTALACAO", "MUSE_WEB_ORIGEM", "MUSE_WEB_OFICINA", "MUSE_WEB_VERSOES", "MUSE_WEB_PROGRAMA_MCP"]) delete env[key];
      let log = "";
      child = spawn(process.execPath, ["server.mjs", "--no-open"], { cwd: folder, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
      child.on("error", () => {});
      child.stdout.on("data", (chunk) => (log = (log + chunk).slice(-4000)));
      child.stderr.on("data", (chunk) => (log = (log + chunk).slice(-4000)));

      const url = `http://127.0.0.1:${port}`;
      const get = (route, cookie) => fetch(`${url}${route}`, { headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(30_000) });
      let home200;
      for (let i = 0; !home200 && i < 300 && child.exitCode === null; i += 1) {
        await sleep(100);
        home200 = await get("/").then((res) => res.ok && res.headers.get("x-muse-web") === "1" && res, () => undefined);
      }
      const key = readKey(env.MUSE_WEB_DATA);
      const cookie = home200 && (await enter(key, port));
      if (!cookie) return `O programa novo não ligou. ${log.trim().slice(-800)}`;
      const parts = [...files.keys()].filter((name) => /^public\/recursos\/.*\.css$/.test(name)).map((name) => name.slice("public".length));
      for (const route of ["/api/overview", "/api/recursos", ...JSON.parse(linked.stdout), ...parts]) {
        const response = await get(route, cookie).catch(() => null);
        if (!response?.ok) return `O programa novo não respondeu direito em ${route}.`;
        await response.arrayBuffer();
      }
      const broken = /O recurso .* não carregou:.*/.exec(log)?.[0];
      if (broken) return broken;
      return await inBrowser(entryUrl(key, port), temp);
    } catch (error) {
      return `Não consegui testar a versão nova: ${error.message}`;
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        if (child.connected) child.disconnect(); // o servidor encerra o Muse e sai
        const force = setTimeout(() => child.kill(), 8000);
        await exited;
        clearTimeout(force);
      }
      await remove(folder);
      await remove(temp);
    }
  }

  // ---------- trocar e voltar ----------

  /** Um arquivo para voltar com dois cliques, mesmo com o programa sem abrir. */
  async function writeShortcut() {
    if (!WIN) return;
    const script = path.join(install, "voltar-versao.mjs");
    const relative = path.relative(data, script);
    const near = !relative.startsWith("..") && !path.isAbsolute(relative);
    const target = near ? `%~dp0${relative.replaceAll("%", "%%")}` : script.replaceAll("%", "%%");
    const lines = [
      "@echo off", "chcp 65001 >nul", "title Voltar a Musa para a versao anterior", 'set "MUSE_WEB_DATA=%~dp0."',
      `node "${target}"`, "pause", "",
    ];
    await replaceFile(path.join(data, "Voltar à versão anterior.cmd"), lines.join("\r\n"));
  }

  async function apply({ changes, resumo, impressao }) {
    const id = `${stamp()}-${randomBytes(3).toString("hex")}`;
    const files = [];
    for (const { caminho, depois } of changes) {
      const before = await readOrNull(inside(install, caminho));
      if (before !== null) await replaceFile(path.join(versions, id, "antes", caminho), before);
      files.push({ caminho, antes: hashOf(before), depois: hashOf(depois) });
    }
    // A versão é anotada antes de trocar: se algo parar no meio, ainda dá para voltar.
    await saveVersion(versions, { id, quando: new Date().toISOString(), resumo, instalacao: install, carimbo: await stampOf(install), arquivos: files, desfeita: null });
    await writeShortcut();
    try {
      for (const { caminho, depois } of changes) {
        const file = inside(install, caminho);
        if (depois === null) await rm(file, { force: true });
        else await replaceFile(file, depois);
      }
    } catch (error) {
      await undoLast({ folder: versions, instalacao: install });
      fail(`Não consegui trocar os arquivos (${error.message}). A versão anterior foi mantida.`, 500);
    }
    const state = await loadState();
    if (state) { // sem a anotação da oficina os arquivos já estão trocados: a próxima abertura a refaz
      state.anteriores = [...new Set([...state.anteriores, state.impressao, impressao])].slice(-20);
      state.impressao = await fingerprint(install);
      await saveState(state);
    }
    for (const old of (await listVersions(versions)).slice(KEEP)) await remove(path.join(versions, old.id));
  }

  async function refuseIfBusy() {
    if (!autoRestart) return; // sem reinício automático, nada que está rodando é interrompido
    if ((await hub.listSessions()).some((session) => session.status === "running")) {
      fail("Há uma conversa em andamento, e reiniciar a interromperia. Espere terminar (ou pare com Esc) e clique de novo.");
    }
  }

  function restart() {
    setTimeout(() => {
      process.once("exit", () => {
        process.exitCode = RESTART;
      });
      setTimeout(() => process.exit(RESTART), 10_000).unref();
      process.emit("SIGTERM"); // o encerramento normal do server.mjs: fecha terminais e o Muse
    }, 800);
  }

  const restartText = () => (autoRestart
    ? "A Musa vai reiniciar em instantes."
    : "Feche a Musa (a janela minimizada “Muse Web”, ou Sair no ícone perto do relógio) e abra de novo para valer.");

  async function respond({ id, aceitar }) {
    if (!proposal || proposal.id !== id) fail("Este cartão não vale mais. Peça ao Muse para propor de novo.", 404);
    if (proposal.estado !== "esperando") fail("Este cartão já foi respondido.");
    const current = proposal;
    if (aceitar !== true) {
      current.estado = "recusado";
      changed();
      return publicProposal();
    }
    return exclusive(async () => {
      await refuseIfBusy();
      current.estado = "testando";
      changed();
      try {
        if ((await fingerprint(install)) !== current.impressao) fail("O programa mudou desde que este cartão apareceu. Peça ao Muse para propor de novo.");
        const problem = await trial(current.changes);
        if (problem) {
          Object.assign(current, { estado: "falhou", mensagem: `A versão nova não passou no teste, então nada foi instalado. ${problem}` });
        } else {
          await apply(current);
          Object.assign(current, { estado: "instalado", mensagem: `Instalado. ${restartText()}` });
          if (autoRestart) restart();
        }
      } catch (error) {
        Object.assign(current, { estado: "falhou", mensagem: hub.explain(error) });
      }
      changed();
      return publicProposal();
    });
  }

  async function back() {
    return exclusive(async () => {
      await refuseIfBusy();
      const record = await undoLast({ folder: versions, instalacao: install }).catch((error) => fail(error.message));
      proposal = null;
      changed();
      if (autoRestart) restart();
      return { mensagem: `Voltei à versão de antes de ${new Date(record.quando).toLocaleString("pt-BR")}. ${restartText()}` };
    });
  }

  async function status() {
    return {
      proposta: publicProposal(),
      versoes: (await listVersions(versions, install)).map(({ id, quando, resumo, arquivos, desfeita }) => ({ id, quando, resumo, arquivos: arquivos.length, desfeita })),
      oficina: existsSync(path.join(workshop, "server.mjs")),
      origem: !existsSync(path.join(install, ".git")),
    };
  }

  return {
    routes: {
      "GET /api/atualizacao/estado": () => status(),
      "GET /api/atualizacao/mudancas": (_, query) => {
        if (!proposal || proposal.id !== query.get("id")) fail("Este cartão não vale mais.", 404);
        return { arquivos: proposal.changes.map(({ caminho, tipo, diff }) => ({ caminho, tipo, diff })) };
      },
      "POST /api/atualizacao/oficina": (body) => exclusive(() => start(body)),
      "POST /api/atualizacao/propor": (body) => propose(body),
      "POST /api/atualizacao/responder": (body) => respond(body),
      "POST /api/atualizacao/voltar": () => back(),
    },
  };
}
