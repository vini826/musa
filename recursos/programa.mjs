// O Muse conhece e usa o próprio programa, por um conector interno (mcp/programa-mcp.mjs) que cada conversa
// recebe, com um segredo só dela. O que é inofensivo acontece na hora; o que mexe em conectores, plugins ou
// rotinas vira um cartão, que só o clique da pessoa (no navegador, com o cookie) executa.
//
// O Muse só liga conectores em pasta que considera confiável. Sem mudar a configuração dele, as pastas que a
// pessoa libera aqui (e as que o próprio programa cria) rodam num `muse serve --trust-workspace`, que confia
// só naquela execução. Se a pasta ganhar conectores ou ganchos próprios depois, a liberação cai.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listProjects, loadPrefs, noFolderTest } from "../projects.mjs";
import { READ_TOOLS, TOOLS } from "../mcp/programa-mcp.mjs";
import { maskArgs, maskText, maskUrl, splitCommand } from "./conectores.mjs";
import { validar } from "./tarefas.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
const SCREENS = { conectores: "Conectores", plugins: "Plugins", habilidades: "Habilidades", rotinas: "Rotinas", projetos: "Projetos", biblioteca: "Biblioteca" };
const PANELS = { detalhes: "Detalhes", alteracoes: "Alterações", arquivos: "Arquivos", navegador: "Navegador", tarefas: "Tarefas" };
const MODES = {
  promptUnmatched: "Perguntar antes de comandos", plan: "Modo plano (só lê)", onRequest: "Perguntar só ao sair da pasta",
  denyUnmatched: "Recusar comandos sem regra", allowAll: "Ignorar permissões",
};
const THEMES = ["claro", "escuro", "sistema"];
const DETAILS = ["resumido", "normal", "completo"];
const DAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const SECRET_NAME = /key|token|secret|passw|pwd|auth|credential|bearer|cookie|senha|chave/i;
const MAX_PENDING = 5;

const CATALOG = `Você está dentro do programa Musa (Muse Web): uma janela em português, no computador da pessoa, para usar o Muse Code.

TELA (se a pessoa não achar um botão, ofereça abrir a tela ou o painel para ela)
- Barra da esquerda: Nova conversa (Ctrl+N), procurar conversas (Ctrl+K), Projetos, Biblioteca, Rotinas, Conectores e plugins e as conversas (botão direito ou "…": fixar, renomear, arquivar).
- Caixa de mensagem: "+" anexa imagens; "/" comandos e habilidades; "@" cita arquivos; microfone (Alt+V). Enter envia (com o Muse trabalhando, manda um recado), Ctrl+Enter põe na fila, Esc para. Tab aceita a sugestão em cinza.
- Apagar conversa: nos três pontinhos dela, "Apagar". Vai para Configurações > Conversas apagadas, de onde dá para restaurar. Só a pessoa apaga; você não tem ferramenta para isso.
- Junto da caixa: pasta do projeto (ou "Nenhuma pasta", que cria uma pasta só da conversa em Documentos\\Musa), modelo (Ctrl+Shift+I), raciocínio (Ctrl+Shift+E) e modo de permissão (Ctrl+Shift+M).
- Painéis da direita, abertos pelo topo: Detalhes, Alterações (Ctrl+Shift+D), Arquivos, Navegador (Ctrl+Shift+B), Tarefas, Conversa paralela (Ctrl+;). Nível de detalhe da conversa: Ctrl+O. Ajuda: Ctrl+/.
- Terminal embutido: Ctrl+' (teclado brasileiro). Só a pessoa digita nele.

FUNÇÕES
- Modos de permissão: "Perguntar antes de comandos" (padrão), "Modo plano" (só lê e propõe), "Perguntar só ao sair da pasta", "Recusar comandos sem regra" e "Ignorar permissões". Só a pessoa troca. Fora do Modo plano, arquivos da pasta do projeto são alterados sem perguntar.
- Ramificar (menu do título), conversa paralela e cópias separadas do projeto (worktrees, em "Local").
- Conectores (servidores MCP), plugins e habilidades: tela "Conectores e plugins". Lá ela adiciona à mão, informa chaves, entra em contas e autoriza o que um plugin pode rodar. Um conector novo vale para conversas abertas ou reconectadas depois.
- Rotinas: pedidos agendados; só rodam com o programa aberto.
- Delegação pelo Claude: um conector à parte deixa o Claude passar tarefas ao Muse (docs/mcp.md).

O QUE VOCÊ PODE, pelas ferramentas
- Ver tudo isto e o que está configurado (ver).
- Na hora: abrir telas, painéis, arquivos da pasta e sites locais (abrir); renomear, fixar e arquivar conversas (organizar_conversa); tema e nível de detalhe (aparencia).
- Só com o clique dela num cartão: conectores (pedir_conector), plugins (pedir_plugin) e rotinas (pedir_rotina).
- Mudar o próprio programa, se ela pedir: pedir_oficina abre uma conversa numa cópia do código; lá, depois de pronto e conferido, pedir_instalacao mostra as mudanças e só o clique dela instala. A versão anterior fica guardada ("/versao" na caixa, ou o ícone perto do relógio, para voltar). Nunca edite a pasta instalada.
- Nunca: trocar o modo de permissão, responder ou aprovar pedidos, ver ou digitar senhas, mexer nas proteções ou apagar conversas. Se pedirem, explique onde ela mesma faz.`;

// ---------- que pastas podem ligar conectores ----------

const key = (folder) => {
  const plain = folder.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : "")).replace(/[\\/]+$/, "");
  return WIN ? plain.toLowerCase() : plain;
};
const exact = (folder) => realpath(folder).catch(() => folder);

/** A confiança do Muse vale para a raiz do repositório Git; sem Git, para a própria pasta. */
function projectRoot(folder) {
  for (let at = folder; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return at;
    if (path.dirname(at) === at) return folder;
  }
}

function museConfig() {
  const base = process.env.XDG_CONFIG_HOME;
  return path.join(base && path.isAbsolute(base) ? base : path.join(homedir(), ".config"), "muse");
}

/** Só lê: a pessoa marcou a pasta como confiável no próprio Muse? */
async function trustedByMuse(folder) {
  try {
    const { projects = {} } = JSON.parse(await readFile(path.join(museConfig(), "trust.json"), "utf8"));
    const wanted = key(await exact(projectRoot(folder)));
    return Object.entries(projects).some(([project, entry]) => entry?.decision === "trusted" && key(project) === wanted);
  } catch {
    return false;
  }
}

// Arquivos que ligam programas quando a pasta é confiável. Instruções e habilidades em texto ficam de fora:
// sozinhas não rodam nada. Nos ajustes, só as partes que ligam programas (regras "Permitir sempre" não contam).
const CONNECTOR_FILES = [".mcp.json", ".musehooks.json", ".muse/mcp.json", ".muse/hooks.json", ".codex/config.toml", ".codex/hooks.json", ".claude/mcp.json"];
const SETTINGS_FILES = [".muse/settings.json", ".muse/settings.local.json", ".claude/settings.json", ".claude/settings.local.json"];
const HOOK_FOLDERS = [".muse/hooks", ".claude/hooks", ".agents/hooks", ".codex/hooks"];
const RUNS = ["mcpServers", "mcp", "hooks", "plugins", "enabledPlugins", "env"];

/** O que a pasta traz que roda sozinho: `hash` ("" se nada) e uma lista para mostrar à pessoa. */
export async function executable(folder) {
  const found = [];
  const list = [];
  const read = (file) => readFile(file).catch((error) => (error.code === "ENOENT" ? null : Buffer.from(`ilegivel:${error.code}`)));
  // Da pasta até a raiz do repositório: a confiança vale para tudo o que está no caminho.
  const root = projectRoot(folder);
  const bases = [folder];
  while (bases[0] !== root && path.dirname(bases[0]) !== bases[0]) bases.unshift(path.dirname(bases[0]));
  for (const base of bases) {
    for (const name of CONNECTOR_FILES) {
      const content = await read(path.join(base, name));
      if (!content) continue;
      found.push([base, name, content.toString("base64")]);
      list.push(name);
      try {
        for (const [server, config] of Object.entries(JSON.parse(content).mcpServers ?? {})) {
          const what = config.url ? maskUrl(config.url) : maskArgs([config.command, ...(config.args ?? [])]).join(" ");
          list.push(`conector ${server}: ${what.slice(0, 300)}`);
        }
      } catch {
        // não é JSON: o nome do arquivo já está na lista
      }
    }
    for (const name of SETTINGS_FILES) {
      const content = await read(path.join(base, name));
      if (!content) continue;
      let parts;
      try {
        const settings = JSON.parse(content);
        parts = RUNS.filter((part) => settings[part] !== undefined).map((part) => [part, settings[part]]);
      } catch {
        parts = [["conteudo", content.toString("base64")]];
      }
      if (!parts.length) continue;
      found.push([base, name, JSON.stringify(parts)]);
      list.push(`${name} (${parts.map(([part]) => part).join(", ")})`);
    }
    for (const name of HOOK_FOLDERS) {
      const entries = await readdir(path.join(base, name), { withFileTypes: true, recursive: true }).catch(() => []);
      for (const entry of entries.filter((e) => e.isFile()).slice(0, 200)) {
        const file = path.join(entry.parentPath ?? entry.path, entry.name);
        found.push([base, path.relative(base, file), (await read(file))?.toString("base64")]);
      }
      if (entries.length) list.push(`${name} (ganchos)`);
    }
  }
  return { hash: found.length ? createHash("sha256").update(JSON.stringify(found)).digest("hex") : "", list: [...new Set(list)] };
}

// ---------- o recurso ----------

export default function programa(context) {
  const { hub, UserError, data } = context;
  const FILE = path.join(data, "programa.json");
  const connectorFile = process.env.MUSE_WEB_PROGRAMA_MCP || path.join(HERE, "..", "mcp", "programa-mcp.mjs");
  const cards = new Map(); // id -> cartão
  const screens = new Map(); // id -> avisa quando a tela responder
  let page = null; // o que a tela contou sobre si: telas, comandos, tema, detalhe
  let writing = Promise.resolve();

  const fail = (message, status) => {
    throw new UserError(message, status);
  };

  async function allowed() {
    try {
      return JSON.parse(await readFile(FILE, "utf8")).liberadas ?? {};
    } catch {
      return {};
    }
  }

  function changeAllowed(change) {
    writing = writing.catch(() => {}).then(async () => {
      const liberadas = await allowed();
      change(liberadas);
      await mkdir(data, { recursive: true });
      await writeFile(`${FILE}.tmp`, JSON.stringify({ liberadas }, null, 2));
      await rename(`${FILE}.tmp`, FILE);
    });
    return writing;
  }

  /** "muse": confiável no Muse. "sem-pasta" e "liberada": confiável só aqui. "mudou" e "fechada": sem conectores. */
  async function folderStatus(folder) {
    if (await trustedByMuse(folder)) return "muse";
    const real = await exact(folder);
    const { hash } = await executable(real);
    const saved = (await allowed())[key(real)];
    if (saved !== undefined) return saved === hash ? "liberada" : "mudou";
    if (!hash && (await noFolderTest([real]))(real)) return "sem-pasta";
    return "fechada";
  }

  /** O que cada conversa recebe: um nome e um segredo novos, para nada se passar por este conector. */
  function connector(access) {
    const name = `musa_${randomBytes(4).toString("hex")}`;
    const token = randomBytes(32).toString("base64url");
    const readOnly = access === "plan";
    const prefix = `mcp__${name}__`;
    return {
      name,
      server: {
        transport: "stdio", command: process.execPath, args: [connectorFile], mode: "optional",
        env: {
          MUSA_PROGRAMA_URL: context.url(), MUSA_PROGRAMA_SEGREDO: token,
          ...(readOnly && { MUSA_PROGRAMA_LEITURA: "1" }),
          ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
        },
      },
      matches(value) {
        const given = Buffer.from(value ?? "");
        return given.length === token.length && timingSafeEqual(given, Buffer.from(token));
      },
      /** As ferramentas daqui não viram pedido de aprovação: o que precisa de clique tem cartão próprio. */
      approves(request, readingOnly) {
        const { kind, toolName } = request.subject ?? {};
        if (kind !== "tool" || !toolName?.startsWith(prefix)) return false;
        const tool = toolName.slice(prefix.length);
        return (readOnly || readingOnly ? READ_TOOLS : TOOLS.map((t) => t.name)).includes(tool);
      },
    };
  }

  hub.companion = {
    connector,
    needsTrustHost: async (folder) => ["sem-pasta", "liberada"].includes(await folderStatus(folder)),
    stillTrusted: async (folder) => ["muse", "sem-pasta", "liberada"].includes(await folderStatus(folder)),
  };

  // ---------- rotas do programa que já existem ----------

  const query = (params) => new URLSearchParams(params);
  const route = (name, body, params = {}) => context.route(name, body, query(params));
  const changed = (sessionId) => context.emit({ type: "programa:pedidos", sessionId });

  async function sessions() {
    const list = await hub.listSessions();
    const prefs = await loadPrefs();
    return { list: list.map((s) => ({ ...s, title: prefs.names[s.sessionId] ?? s.title })), prefs };
  }

  // ---------- cartões ----------

  const publicCard = ({ run, fingerprint, ...card }) => card;

  function card(sessionId, { titulo, linhas, avisos = [], botao, run, conector }) {
    const fingerprint = JSON.stringify([titulo, linhas, botao]);
    const pending = [...cards.values()].filter((c) => c.sessionId === sessionId && c.estado === "esperando");
    const same = pending.find((c) => c.fingerprint === fingerprint);
    if (!same) {
      if (pending.length >= MAX_PENDING) fail("Já há cartões demais esperando a pessoa. Espere ela decidir.", 409);
      const id = randomBytes(12).toString("hex");
      cards.set(id, { id, sessionId, titulo, linhas, avisos, botao, run, fingerprint, conector, estado: "esperando", mensagem: null });
      for (const old of cards.keys()) {
        if (cards.size <= 100) break;
        cards.delete(old);
      }
      changed(sessionId);
    }
    return "O cartão apareceu na conversa. Nada foi feito ainda: a pessoa decide clicando. Diga a ela, em uma frase, para conferir o cartão, e encerre a resposta.";
  }

  async function answer({ id, aceitar }) {
    const found = cards.get(id) ?? fail("Este cartão não existe mais. Peça ao Muse de novo.", 404);
    if (found.estado !== "esperando") fail("Este cartão já foi respondido.", 409);
    if (aceitar !== true) {
      found.estado = "recusado";
      changed(found.sessionId);
      return publicCard(found);
    }
    found.estado = "fazendo";
    changed(found.sessionId);
    try {
      Object.assign(found, { estado: "feito", mensagem: (await found.run()) ?? null });
    } catch (error) {
      Object.assign(found, { estado: "falhou", mensagem: hub.explain(error) });
    }
    changed(found.sessionId);
    return publicCard(found);
  }

  // ---------- conectores, plugins e rotinas ----------

  const clean = (value) => String(value ?? "").trim();

  function refuseSecrets(args) {
    const secret = "Isso leva uma senha ou chave, e eu não passo segredos adiante. A pessoa precisa adicionar pela tela Conectores e plugins (use abrir tipo=tela nome=conectores).";
    if (args.tipo === "endereco") {
      let url;
      try {
        url = new URL(args.endereco);
      } catch {
        return; // a validação da rota explica o que falta
      }
      const inQuery = [...url.searchParams.keys()].some((name) => SECRET_NAME.test(name));
      if (url.username || url.password || inQuery || maskUrl(`${url.origin}${url.pathname}`).includes("•••")) fail(secret);
    } else {
      const parts = splitCommand(args.comando) ?? [];
      if (maskArgs(parts).some((shown, i) => shown.includes("•••") && !parts[i].includes("•••"))) fail(secret);
    }
  }

  const userServers = async () => (await route("GET /api/conectores/mcp", undefined)).conectores.filter((c) => !c.project);

  async function askConnector(sessionId, args) {
    const { acao } = args;
    const nome = clean(args.nome);
    const describe = (server) => [{ rotulo: server.kind === "endereco" ? "Endereço" : "Comando", valor: server.address ?? server.command }];
    if (acao === "adicionar") {
      const endereco = clean(args.endereco);
      const comando = clean(args.comando);
      if (/[\r\n]/.test(comando)) fail("Escreva o comando em uma linha só.");
      if (Boolean(endereco) === Boolean(comando)) fail("Informe o endereco (conector da internet) ou o comando (conector no computador), só um deles.");
      const body = endereco ? { nome, tipo: "endereco", endereco } : { nome, tipo: "programa", comando };
      refuseSecrets(body);
      await route("POST /api/conectores/mcp/adicionar", body); // sem confirmar: só confere
      if ((await userServers()).some((c) => c.name === nome)) fail("Já existe um conector com esse nome. Escolha outro ou peça para remover o antigo.");
      return card(sessionId, {
        titulo: `Adicionar o conector “${nome}”?`,
        linhas: [endereco ? { rotulo: "Endereço", valor: new URL(endereco).href } : { rotulo: "Comando", valor: comando }],
        avisos: [
          endereco ? "O Muse vai poder conversar com esse serviço. Só adicione se confiar nele."
            : "Isto roda um programa no seu computador, com as suas permissões. Só adicione se confiar na origem.",
          "Vale para todas as conversas, inclusive no terminal.",
        ],
        botao: "Adicionar",
        conector: endereco ? nome : null,
        run: async () => {
          await route("POST /api/conectores/mcp/adicionar", { ...body, confirmar: true });
          if (endereco) {
            try {
              await route("POST /api/conectores/mcp/entrar", { nome });
            } catch (error) {
              return `Conector adicionado, mas não consegui abrir a entrada: ${hub.explain(error)}`;
            }
          }
          return "Conector adicionado.";
        },
      });
    }
    const server = (await userServers()).find((c) => c.name === nome) ?? fail("Não há conector com esse nome na configuração da pessoa. Veja ver o_que=conectores.");
    if (acao === "remover") {
      return card(sessionId, {
        titulo: `Remover o conector “${nome}”?`, linhas: describe(server), avisos: ["Some de todas as conversas."], botao: "Remover",
        run: async () => {
          await route("POST /api/conectores/mcp/remover", { nome, confirmar: true });
          return "Conector removido.";
        },
      });
    }
    if (acao !== "ligar" && acao !== "desligar") fail("Ação inválida.");
    const ligado = acao === "ligar";
    return card(sessionId, {
      titulo: `${ligado ? "Ligar" : "Desligar"} o conector “${nome}”?`, linhas: describe(server), botao: ligado ? "Ligar" : "Desligar",
      run: async () => {
        await route("POST /api/conectores/mcp/ligar", { nome, ligado });
        return ligado ? "Conector ligado." : "Conector desligado.";
      },
    });
  }

  async function askPlugin(sessionId, args) {
    const { acao } = args;
    const nome = clean(args.nome);
    const view = await route("GET /api/conectores/plugins", undefined);
    if (acao === "instalar") {
      const loja = clean(args.loja);
      const found = view.disponiveis.find((p) => p.name === nome && p.marketplace === loja)
        ?? fail("Esse plugin não está em nenhuma loja cadastrada com esse nome. Veja ver o_que=plugins (lojas são adicionadas pela tela).");
      if (found.installed) fail("Esse plugin já está instalado.");
      const store = view.lojas.find((s) => s.name === loja);
      return card(sessionId, {
        titulo: `Instalar o plugin “${nome}”?`,
        linhas: [{ rotulo: "Loja", valor: `${loja}${store?.source ? ` (${store.source})` : ""}` }, { rotulo: "Descrição", valor: found.description || "Sem descrição." }],
        avisos: ["Um plugin pode trazer conectores e comandos. O que ele quiser rodar sozinho precisa ainda da sua autorização na tela Plugins."],
        botao: "Instalar",
        run: async () => {
          await route("POST /api/conectores/plugins/instalar", { nome, loja, confirmar: true });
          return "Plugin instalado. Confira na tela Plugins se ele pede autorização.";
        },
      });
    }
    const plugin = view.plugins.find((p) => p.id === nome || p.name === nome) ?? fail("Esse plugin não está instalado.");
    const lines = [{ rotulo: "Plugin", valor: `${plugin.name} ${plugin.version ?? ""}`.trim() }];
    if (acao === "remover") {
      return card(sessionId, {
        titulo: `Remover o plugin “${plugin.name}”?`, linhas: lines, botao: "Remover",
        run: async () => {
          await route("POST /api/conectores/plugins/remover", { id: plugin.id, confirmar: true });
          return "Plugin removido.";
        },
      });
    }
    if (acao !== "ligar" && acao !== "desligar") fail("Ação inválida.");
    const ligado = acao === "ligar";
    return card(sessionId, {
      titulo: `${ligado ? "Ligar" : "Desligar"} o plugin “${plugin.name}”?`, linhas: lines, botao: ligado ? "Ligar" : "Desligar",
      run: async () => {
        await route("POST /api/conectores/plugins/ligar", { id: plugin.id, ligado });
        return ligado ? "Plugin ligado." : "Plugin desligado.";
      },
    });
  }

  function when(q) {
    if (q.tipo === "horas") return `A cada ${q.cada} hora(s)`;
    if (q.tipo === "uma") return `Uma vez, em ${q.data.split("-").reverse().join("/")} às ${q.hora}`;
    if (q.tipo === "diario") return `Todo dia às ${q.hora}`;
    return `Toda ${q.dias.map((d) => DAYS[d]).join(", ")} às ${q.hora}`;
  }

  async function askRoutine(sessionId, args, folder) {
    const { acao } = args;
    const nome = clean(args.nome);
    const { rotinas } = await route("GET /api/tarefas/rotinas", undefined);
    if (acao === "criar") {
      const projects = await listProjects((await sessions()).list);
      const wanted = clean(args.projeto);
      const project = projects.find((p) => p.exists && (wanted ? key(p.path) === key(wanted) || p.name.toLowerCase() === wanted.toLowerCase() : key(p.path) === key(folder)));
      if (!project) fail(wanted ? "Não achei esse projeto na lista (veja ver o_que=projetos)." : "A pasta desta conversa não é um projeto da lista. Diga o projeto (veja ver o_que=projetos).");
      const body = {
        nome, pedido: clean(args.instrucoes), project: project.path, quando: args.quando,
        modo: args.sem_regra === "recusar" ? "denyUnmatched" : "promptUnmatched", // nunca "Ignorar permissões"
      };
      const routine = validar(body, UserError);
      return card(sessionId, {
        titulo: `Criar a rotina “${routine.nome}”?`,
        linhas: [
          { rotulo: "Quando", valor: when(routine.quando) },
          { rotulo: "Projeto", valor: project.path },
          { rotulo: "O que o Muse vai receber", valor: routine.pedido },
          { rotulo: "Comandos sem regra", valor: MODES[routine.modo] },
        ],
        avisos: ["Roda sozinha, só com o programa aberto. Dentro do projeto o Muse altera arquivos sem perguntar."],
        botao: "Criar rotina",
        run: async () => {
          await route("POST /api/tarefas/rotina-salvar", body);
          return "Rotina criada. Veja na tela Rotinas.";
        },
      });
    }
    const matches = rotinas.filter((r) => r.nome.toLowerCase() === nome.toLowerCase());
    if (matches.length !== 1) fail(matches.length ? "Há mais de uma rotina com esse nome. A pessoa precisa fazer isso na tela Rotinas." : "Não há rotina com esse nome.");
    const [routine] = matches;
    const lines = [{ rotulo: "Quando", valor: when(routine.quando) }, { rotulo: "Pedido", valor: routine.pedido }];
    if (acao === "remover") {
      return card(sessionId, {
        titulo: `Apagar a rotina “${routine.nome}”?`, linhas: lines, botao: "Apagar",
        run: async () => {
          await route("POST /api/tarefas/rotina-apagar", { id: routine.id });
          return "Rotina apagada. As conversas que ela criou continuam.";
        },
      });
    }
    if (acao !== "ligar" && acao !== "desligar") fail("Ação inválida.");
    const ligada = acao === "ligar";
    return card(sessionId, {
      titulo: `${ligada ? "Ligar" : "Desligar"} a rotina “${routine.nome}”?`, linhas: lines, botao: ligada ? "Ligar" : "Desligar",
      run: async () => {
        await route("POST /api/tarefas/rotina-ligar", { id: routine.id, ligada });
        return ligada ? "Rotina ligada." : "Rotina desligada.";
      },
    });
  }

  // ---------- mudar o próprio programa (recursos/atualizacao.mjs) ----------

  function askWorkshop(sessionId, args) {
    const pedido = clean(args.pedido);
    if (!pedido) fail("Diga o que a pessoa quer mudar no programa.");
    if (pedido.length > 4000) fail("O pedido está grande demais.");
    return card(sessionId, {
      titulo: "Abrir a oficina para mudar o programa?",
      linhas: [{ rotulo: "O que o Muse vai receber lá", valor: pedido }],
      avisos: [
        "Abre uma conversa nova numa cópia do código (a oficina). O programa instalado não muda agora.",
        "A pasta da oficina fica liberada: lá o Muse pode usar o programa e os seus conectores.",
        "Na cópia o Muse altera arquivos sem perguntar; comandos continuam pedindo a sua aprovação.",
        "Para a mudança valer, você ainda terá de clicar em Instalar, depois de ver o que mudou.",
      ],
      botao: "Abrir a oficina",
      run: async () => (await route("POST /api/atualizacao/oficina", { pedido, de: sessionId })).mensagem,
    });
  }

  // ---------- ver ----------

  const json = (value) => JSON.stringify(value, null, 1);

  async function see(sessionId, what, info) {
    const params = { sessionId };
    switch (what) {
      case "programa": {
        const commands = page?.comandos?.length ? `\n\nCOMANDOS DA CAIXA (digitados com "/")\n${page.comandos.map((c) => `- /${c.nome}: ${c.descricao}`).join("\n")}` : "";
        return `${CATALOG}${commands}`;
      }
      case "ajustes": {
        const { meta } = hub.view(sessionId);
        return json({
          pasta: info.workspaceRoot, modo_de_permissao: MODES[meta.approvalMode] ?? meta.approvalMode, modelo: meta.modelId ?? "padrão do Muse",
          raciocinio: meta.effort ?? "padrão", tema: page?.tema ?? "do sistema", detalhe: page?.detalhe ?? "normal",
          conversa_paralela: info.side,
        });
      }
      case "conectores": {
        const { conectores, projetoIgnorado } = await route("GET /api/conectores/mcp", undefined, params);
        return json({
          conectores: conectores.map((c) => ({
            nome: c.name, ligado: c.enabled, tipo: c.kind === "endereco" ? "endereço" : "programa", endereco_ou_comando: c.address ?? c.command,
            do_projeto: c.project, segredos_configurados: c.secrets.length, entrada: c.auth,
          })),
          projeto_ignorado: projetoIgnorado,
        });
      }
      case "plugins": {
        const view = await route("GET /api/conectores/plugins", undefined);
        return json({
          instalados: view.plugins.map((p) => ({ nome: p.name, ligado: p.enabled, descricao: p.description, esperando_autorizacao: p.runs.some((r) => r.status === "review_needed") })),
          disponiveis: view.disponiveis.filter((p) => !p.installed).slice(0, 100).map((p) => ({ nome: p.name, loja: p.marketplace, descricao: p.description.slice(0, 200) })),
          lojas: view.lojas.map((s) => s.name),
        });
      }
      case "habilidades": {
        const { habilidades } = await route("GET /api/conectores/habilidades", undefined, params);
        return json(habilidades.map((s) => ({ nome: s.name, descricao: s.description.slice(0, 200), escopo: s.scope, ativacao: s.activation })));
      }
      case "rotinas": {
        const { rotinas } = await route("GET /api/tarefas/rotinas", undefined);
        return json(rotinas.map((r) => ({
          nome: r.nome, quando: when(r.quando), ligada: r.ligada, projeto: r.project, comandos_sem_regra: MODES[r.modo],
          pedido: maskText(r.pedido.slice(0, 500)), ultima: r.ultima?.situacao ?? null,
        })));
      }
      case "tarefas":
        return json(await route("GET /api/tarefas/lista", undefined, params)).slice(0, 20_000);
      case "conversas": {
        const { list, prefs } = await sessions();
        return json(list.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 60).map((s) => ({
          id: s.sessionId, titulo: maskText(s.title ?? "Sem título").slice(0, 100), pasta: s.workspaceRoot,
          fixada: prefs.pinned.includes(s.sessionId), arquivada: prefs.archived.includes(s.sessionId), rodando: s.status === "running",
          ...(s.sessionId === sessionId && { esta: true }),
        })));
      }
      case "projetos":
        return json((await listProjects((await sessions()).list)).filter((p) => p.exists).map(({ name, path: folder }) => ({ nome: name, pasta: folder })));
      case "pedidos": {
        const mine = [...cards.values()].filter((c) => c.sessionId === sessionId);
        const { proposta } = await route("GET /api/atualizacao/estado", undefined);
        if (proposta?.sessionId === sessionId) mine.push({ ...proposta, titulo: "Instalar a mudança no programa" });
        return json(mine.map((c) => ({ pedido: c.titulo, situacao: c.estado === "esperando" ? "esperando a pessoa" : c.estado, resultado: c.mensagem })));
      }
      default:
        return fail("Diga o que ver: programa, ajustes, conectores, plugins, habilidades, rotinas, tarefas, conversas, projetos ou pedidos.");
    }
  }

  // ---------- o que acontece na tela ----------

  /** Pede à tela e espera ela confirmar, para não dizer que abriu o que ninguém viu. */
  async function onScreen(sessionId, action) {
    const id = randomBytes(12).toString("hex");
    const done = new Promise((resolve) => {
      screens.set(id, resolve);
      setTimeout(() => resolve(null), Number(process.env.MUSE_WEB_TELA_MS) || 4000).unref();
    });
    context.emit({ type: "programa:acao", id, sessionId, ...action });
    const result = await done;
    screens.delete(id);
    if (!result) fail("A pessoa não está com esta conversa na tela agora, então nada foi aberto.");
    if (!result.ok) fail(result.mensagem || "A tela não conseguiu fazer isso.");
    return "Feito.";
  }

  async function open(sessionId, args, info) {
    const { tipo } = args;
    if (tipo === "tela") {
      const nome = clean(args.nome);
      if (!Object.hasOwn(SCREENS, nome)) fail(`Telas: ${Object.keys(SCREENS).join(", ")}.`);
      return onScreen(sessionId, { acao: "tela", nome });
    }
    if (tipo === "painel") {
      const nome = clean(args.nome);
      if (!Object.hasOwn(PANELS, nome)) fail(`Painéis: ${Object.keys(PANELS).join(", ")}.`);
      return onScreen(sessionId, { acao: "painel", nome });
    }
    if (tipo === "arquivo") {
      let file = clean(args.caminho);
      if (path.isAbsolute(file)) file = path.relative(await exact(info.workspaceRoot), await exact(file));
      if (!file) fail("Diga o caminho do arquivo.");
      file = file.split(path.sep).join("/");
      // A rota do painel Arquivos confere que o caminho (com links seguidos) fica dentro da pasta.
      await route("GET /api/arquivos/ler", undefined, { sessionId, path: file });
      return onScreen(sessionId, { acao: "arquivo", caminho: file });
    }
    if (tipo === "endereco") {
      if (info.readOnly) fail("No modo de leitura não abro sites.");
      let url;
      try {
        url = new URL(clean(args.endereco).replace(/^(localhost|127\.0\.0\.1)/i, "http://$1"));
      } catch {
        fail("Endereço inválido.");
      }
      const mine = new URL(context.url());
      if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.port === mine.port || url.username || url.password) {
        fail("A prévia do navegador só abre sites deste computador (http://localhost:PORTA). Para sites da internet, passe o link na resposta.");
      }
      return onScreen(sessionId, { acao: "endereco", endereco: `${url.host}${url.pathname}${url.search}${url.hash}` });
    }
    return fail("Tipo inválido: tela, painel, arquivo ou endereco.");
  }

  async function organize(sessionId, args) {
    const { acao } = args;
    const target = clean(args.conversa) || sessionId;
    const { list } = await sessions();
    if (target !== sessionId && !list.some((s) => s.sessionId === target)) fail("Não achei essa conversa. Veja ver o_que=conversas.");
    const changes = {
      renomear: () => ({ name: clean(args.nome) || fail("Diga o novo nome.") }),
      fixar: () => ({ pinned: true }), desafixar: () => ({ pinned: false }),
      arquivar: () => ({ archived: true }), desarquivar: () => ({ archived: false }),
    };
    if (!Object.hasOwn(changes, acao)) fail("Ação inválida.");
    await route("POST /api/prefs", { sessionId: target, ...changes[acao]() });
    context.emit({ type: "sessions" });
    return "Feito.";
  }

  async function appearance(sessionId, { tema, detalhe }) {
    if (tema !== undefined && !THEMES.includes(tema)) fail("Temas: claro, escuro ou sistema.");
    if (detalhe !== undefined && !DETAILS.includes(detalhe)) fail("Detalhe: resumido, normal ou completo.");
    if (tema === undefined && detalhe === undefined) fail("Diga o tema ou o nível de detalhe.");
    return onScreen(sessionId, { acao: "aparencia", tema, detalhe });
  }

  /** Pedido do conector interno. O segredo diz de qual conversa é; o que ela pode é conferido agora, não no início. */
  async function internal(body, authorization) {
    const token = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
    const info = token && hub.conversationOf(token);
    if (!info) fail("Esta conversa não está mais ligada ao programa. Peça à pessoa para abrir a conversa de novo.", 401);
    const { ferramenta, args = {} } = body ?? {};
    if (!TOOLS.some((t) => t.name === ferramenta) || args === null || typeof args !== "object") fail("Pedido inválido.");
    if (info.readOnly && !READ_TOOLS.includes(ferramenta)) fail("Esta conversa é só de leitura: nada pode ser mudado por aqui.", 403);
    const { sessionId } = info;
    const run = {
      ver: () => see(sessionId, args.o_que, info),
      abrir: () => open(sessionId, args, info),
      organizar_conversa: () => organize(sessionId, args),
      aparencia: () => appearance(sessionId, args),
      pedir_conector: () => askConnector(sessionId, args),
      pedir_plugin: () => askPlugin(sessionId, args),
      pedir_rotina: () => askRoutine(sessionId, args, info.workspaceRoot),
      pedir_oficina: () => askWorkshop(sessionId, args),
      pedir_instalacao: async () => (await route("POST /api/atualizacao/propor", { sessionId, resumo: args.resumo })).texto,
    };
    return { texto: await run[ferramenta]() };
  }

  // ---------- o que a tela (com o cookie) pede ----------

  /** A pasta vem de uma conversa aberta ou da lista de projetos, nunca de um caminho solto. */
  const folderFrom = async ({ sessionId, project }) => exact(await context.rootFor(query(sessionId ? { sessionId } : { project })));

  async function status(params) {
    const sessionId = params.get("sessionId");
    const folder = await folderFrom({ sessionId, project: params.get("project") });
    const found = await folderStatus(folder);
    if (found === "fechada" || found === "mudou") {
      return { estado: "liberar", mudou: found === "mudou", pasta: folder, traz: (await executable(folder)).list };
    }
    if (sessionId) {
      const info = hub.describe(sessionId);
      // Liberada (ou confiada no terminal) depois de a conversa abrir: ela ainda não ligou os conectores.
      if (info.connector && found !== "muse" && !info.trustHost) return { estado: "reconectar", pasta: folder };
    }
    return { estado: "ok", pasta: folder, por: found };
  }

  async function allow(body, on) {
    const folder = await folderFrom(body);
    const { sessionId } = body;
    if (sessionId && hub.describe(sessionId).running) fail("Espere o Muse terminar (ou pare com Esc) antes de mudar isso.", 409);
    // A confiança vale para o repositório inteiro: se ele for a pasta pessoal, liberar uma subpasta libera tudo.
    const home = key(await exact(homedir()));
    if ([folder, projectRoot(folder)].some((at) => key(at) === home || key(at) === key(path.parse(at).root))) {
      fail("Essa pasta é grande demais para liberar (a pasta pessoal ou um disco inteiro, inclusive como raiz de um repositório Git). Use uma pasta de projeto.");
    }
    if (!(await stat(folder)).isDirectory()) fail("A pasta não existe mais.", 404);
    const { hash } = await executable(folder);
    await changeAllowed((list) => {
      if (on) list[key(folder)] = hash;
      else delete list[key(folder)];
    });
    if (sessionId) await hub.reload(sessionId);
    return {};
  }

  function report(body) {
    const text = (value) => String(value ?? "").slice(0, 200);
    page = {
      comandos: (Array.isArray(body.comandos) ? body.comandos : []).slice(0, 60).map((c) => ({ nome: text(c?.nome), descricao: text(c?.descricao) })),
      tema: THEMES.includes(body.tema) ? body.tema : "sistema",
      detalhe: DETAILS.includes(body.detalhe) ? body.detalhe : "normal",
    };
    return {};
  }

  return {
    routes: {
      "GET /api/programa/estado": (_, params) => status(params),
      "GET /api/programa/pedidos": (_, params) => ({ pedidos: [...cards.values()].filter((c) => c.sessionId === params.get("sessionId")).map(publicCard) }),
      "POST /api/programa/pedido": (body) => answer(body),
      "POST /api/programa/liberar": (body) => allow(body, true),
      "POST /api/programa/fechar": (body) => allow(body, false),
      "POST /api/programa/reconectar": async ({ sessionId }) => {
        await hub.reload(sessionId);
        return {};
      },
      "POST /api/programa/tela": (body) => report(body),
      "POST /api/programa/feito": ({ id, ok, mensagem }) => {
        screens.get(id)?.({ ok: ok === true, mensagem: typeof mensagem === "string" ? mensagem.slice(0, 300) : "" });
        return {};
      },
    },
    // Sem cookie: quem chama é o conector interno, com o segredo da conversa (server.mjs barra navegador).
    internal: { "/api/programa/interno": internal },
  };
}
