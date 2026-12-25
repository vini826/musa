// Terminal embutido: abre um PowerShell (no Mac e Linux, o shell do sistema) e repassa a tela ao navegador.
// Um terminal dá controle total do computador. Só se chega aqui passando pelas checagens do server.mjs
// (Host, Origin e cookie), GET não cria nem digita nada, e a pasta vem de context.rootFor.
//
// Cada terminal tem uma cópia da tela no servidor (xterm sem tela). Quem conecta ou reconecta recebe essa
// cópia e, depois, só o que for novo. Assim, recarregar a página não perde nada.
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, release } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const WINDOWS = process.platform === "win32";
const MAX_TERMINALS = 12;
const SCROLLBACK = 3000;
const PAUSE_AT = 1_000_000; // caracteres ainda não processados
const RESUME_AT = 200_000;
const ID = /^[a-zA-Z0-9-]{8,40}$/;

const windowsPty = WINDOWS ? { backend: "conpty", buildNumber: Number(release().split(".")[2]) || 0 } : undefined;

function shell() {
  if (!WINDOWS) {
    const file = process.env.SHELL || "/bin/bash";
    return { file, args: process.platform === "darwin" ? ["-l"] : [], name: path.basename(file) };
  }
  const seven = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe");
  const five = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return { file: existsSync(seven) ? seven : five, args: ["-NoLogo"], name: "PowerShell" };
}

function environment() {
  const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
  // O que é do próprio Muse Web não passa para os programas da pessoa (um site de teste usaria a mesma PORT).
  for (const key of Object.keys(env)) if (key.startsWith("MUSE_WEB_")) delete env[key];
  delete env.PORT;
  return env;
}

/** Arquivos do xterm que o navegador carrega, direto de node_modules. */
function vendor() {
  try {
    const lib = (name, file) => path.join(path.dirname(require.resolve(name)), file);
    const js = "text/javascript; charset=utf-8";
    return {
      "/vendor/xterm.mjs": [lib("@xterm/xterm", "xterm.mjs"), js],
      "/vendor/xterm.css": [lib("@xterm/xterm", "../css/xterm.css"), "text/css; charset=utf-8"],
      "/vendor/xterm-fit.mjs": [lib("@xterm/addon-fit", "addon-fit.mjs"), js],
      "/vendor/xterm-links.mjs": [lib("@xterm/addon-web-links", "addon-web-links.mjs"), js],
    };
  } catch {
    return {};
  }
}

/** Fecha os canais com o processo. Sem isso, no Windows sobra um conhost.exe para cada terminal encerrado. */
function closePipes(proc) {
  const agent = proc._agent;
  if (!agent) return;
  agent.inSocket.destroy();
  agent._conoutSocketWorker?.dispose();
}

function killProcess(proc) {
  // O node-pty 1.1.0 fecha o console e só depois tenta listar os processos dele, o que sempre falha com
  // "AttachConsole failed". Fechar o console já encerra tudo o que está dentro.
  if (WINDOWS && proc._agent) proc._agent._getConsoleProcessList = () => Promise.resolve([]);
  try {
    proc.kill();
  } catch {
    // já tinha encerrado
  }
}

export default function (context) {
  const terminals = new Map();
  const clients = new Set(); // janelas com o fluxo aberto

  function libraries() {
    try {
      return {
        pty: require("node-pty"),
        Screen: require("@xterm/headless").Terminal,
        SerializeAddon: require("@xterm/addon-serialize").SerializeAddon,
      };
    } catch (error) {
      console.error("Terminal:", error.message);
      throw new context.UserError("O terminal não está instalado. Instale a Musa de novo para baixar o que falta.", 500);
    }
  }

  const info = (t) => ({ id: t.id, root: t.root, cols: t.cols, rows: t.rows, exit: t.exit });

  function sendViewers(t, message) {
    for (const client of t.viewers) client.send(message);
  }

  /** Manda a tela atual e, dali em diante, as novidades. As escritas são processadas em ordem, sem buraco. */
  function attach(t, client) {
    t.screen.write("", () => {
      if (!client.open) return;
      client.send({ type: "sync", ...info(t), seq: t.seq, screen: t.serializer.serialize() });
      t.viewers.add(client);
    });
  }

  /** Junta a saída de alguns milissegundos, para não mandar milhares de pedacinhos. */
  function flush(t) {
    clearTimeout(t.timer);
    t.timer = null;
    const data = t.buffer;
    if (!data) return;
    t.buffer = "";
    t.pending += data.length;
    // Um comando que despeja texto sem parar espera a tela acompanhar.
    if (t.pending > PAUSE_AT) t.proc.pause();
    t.screen.write(data, () => {
      t.pending -= data.length;
      if (t.pending < RESUME_AT) t.proc.resume();
      t.seq += 1;
      sendViewers(t, { type: "data", id: t.id, seq: t.seq, data });
    });
  }

  function remove(t) {
    if (!terminals.delete(t.id)) return;
    clearTimeout(t.timer);
    if (!t.dead) {
      t.proc.resume(); // pausado por excesso de saída, o processo não avisaria que saiu
      killProcess(t.proc);
    }
    t.dead = true;
    for (const client of clients) client.send({ type: "removed", id: t.id });
    t.viewers.clear();
    t.screen.dispose();
  }

  async function folderFor({ sessionId, project }) {
    if (!sessionId && !project) return homedir(); // nenhum projeto escolhido ainda
    const query = new URLSearchParams(sessionId ? { sessionId: String(sessionId) } : { project: String(project) });
    const root = await context.rootFor(query);
    const found = root && (await stat(root).catch(() => null));
    if (!found?.isDirectory()) throw new context.UserError("A pasta desta conversa não existe mais.", 404);
    return root;
  }

  const clamp = (value, fallback, min, max) => (Number.isInteger(value) ? Math.min(Math.max(value, min), max) : fallback);

  async function create({ id, sessionId, project, cols, rows }) {
    if (typeof id !== "string" || !ID.test(id)) throw new context.UserError("Formato de requisição inválido.", 400);
    const root = await folderFor({ sessionId, project });
    if (terminals.has(id)) throw new context.UserError("Este terminal já existe.", 409);
    if (terminals.size >= MAX_TERMINALS) throw new context.UserError(`Já há ${MAX_TERMINALS} terminais abertos. Feche um para abrir outro.`, 409);
    const { pty, Screen, SerializeAddon } = libraries();
    const size = { cols: clamp(cols, 100, 2, 500), rows: clamp(rows, 24, 1, 300) };
    const screen = new Screen({ ...size, scrollback: SCROLLBACK, allowProposedApi: true, windowsPty });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer);

    const { file, args } = shell();
    let proc;
    try {
      proc = pty.spawn(file, args, { ...size, cwd: root, env: environment(), name: "xterm-256color" });
    } catch (error) {
      console.error("Terminal:", error.message);
      throw new context.UserError("Não consegui abrir o terminal nesta pasta.", 500);
    }
    // Escrever num processo que acabou de sair não pode derrubar o programa.
    proc._agent?.inSocket.on("error", () => {});

    const t = { id, root, ...size, proc, screen, serializer, seq: 0, buffer: "", timer: null, pending: 0, viewers: new Set(), exit: null, dead: false };
    terminals.set(id, t);
    // Perguntas do programa ao terminal ("onde está o cursor?") sem nenhuma janela olhando.
    screen.onData((data) => {
      if (!t.viewers.size && !t.dead) proc.write(data);
    });
    proc.onData((data) => {
      t.buffer += data;
      t.timer ??= setTimeout(() => flush(t), 8);
    });
    proc.onExit(({ exitCode }) => {
      const alreadyDead = t.dead;
      t.dead = true;
      closePipes(proc);
      if (alreadyDead || !terminals.has(id)) return;
      flush(t);
      screen.write("", () => {
        if (!terminals.has(id)) return;
        t.exit = exitCode;
        // Saída normal ("exit") fecha a aba; um erro fica na tela para a pessoa ler.
        if (exitCode === 0) remove(t);
        else sendViewers(t, { type: "exit", id, exit: exitCode });
      });
    });
    for (const client of clients) attach(t, client);
    return info(t);
  }

  function find(id) {
    const t = terminals.get(id);
    if (!t) throw new context.UserError("Este terminal já foi encerrado.", 404);
    return t;
  }

  return {
    routes: {
      "GET /api/terminal/list": async () => ({ shell: shell().name, windowsPty, terminals: [...terminals.values()].map(info) }),
      "POST /api/terminal/create": create,
      "POST /api/terminal/input": async ({ id, data }) => {
        const t = find(id);
        if (typeof data !== "string") throw new context.UserError("Formato de requisição inválido.", 400);
        if (!t.dead) t.proc.write(data);
        return {};
      },
      "POST /api/terminal/resize": async ({ id, cols, rows }) => {
        const t = find(id);
        const size = { cols: clamp(cols, t.cols, 2, 500), rows: clamp(rows, t.rows, 1, 300) };
        if (size.cols === t.cols && size.rows === t.rows) return {};
        Object.assign(t, size);
        try {
          if (!t.dead) t.proc.resize(size.cols, size.rows);
        } catch {
          // o processo saiu neste instante
        }
        t.screen.write("", () => t.screen.resize(size.cols, size.rows));
        return {};
      },
      "POST /api/terminal/close": async ({ id }) => {
        const t = terminals.get(id);
        if (t) remove(t);
        return {};
      },
    },
    raw: {
      // Um só fluxo para todos os terminais: o navegador aceita poucas conexões abertas ao mesmo tempo.
      "GET /api/terminal/stream": (req, res) => {
        const stream = context.sse(res);
        const client = { send: stream.send, end: stream.end, open: true };
        clients.add(client);
        stream.onClose(() => {
          client.open = false;
          clients.delete(client);
          for (const t of terminals.values()) t.viewers.delete(client);
        });
        client.send({ type: "list", ids: [...terminals.keys()] });
        for (const t of terminals.values()) attach(t, client);
      },
    },
    static: vendor(),
    close: async () => {
      for (const client of clients) client.end();
      clients.clear();
      for (const t of [...terminals.values()]) remove(t);
    },
  };
}
