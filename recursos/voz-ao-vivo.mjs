// Ditado palavra por palavra: o mesmo do Muse do terminal (Alt+V), num Muse escondido que só ouve.
// O microfone é aberto pelo próprio Muse (o padrão do Windows) e nós só lemos o que ele escreve na caixa.
// Nada é enviado como mensagem: nunca apertamos Enter. Sem os pacotes, ou se a tela do Muse mudar,
// o navegador volta sozinho ao ditado em trechos (voice.mjs).
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { findMuse } from "../muse.mjs";

const IDLE_MS = 10 * 60_000; // fecha o Muse escondido depois de um tempo sem usar
const SILENT_MS = 6000; // o navegador parou de dar sinal: solta o microfone
const COLS = 1000; // largo, para a frase não quebrar em linhas
const ROWS = 40;
const ALT_V = "\u001bv";
const IDLE_TITLE = /^── Voice input \(Alt\+V to start\)/;
const RECORDING_TITLE = /^── Recording \(Alt\+V to finish\)/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lê o texto da caixa do Muse na tela emulada. */
export function readBox(lines) {
  const top = lines.findIndex((line) => line.startsWith("── "));
  if (top < 0) return null;
  const bottom = lines.findIndex((line, i) => i > top && line.startsWith("──────────"));
  if (bottom < 0) return null;
  const text = lines.slice(top + 1, bottom)
    .map((line, i) => line.slice(i === 0 && line.startsWith("❯") ? 1 : 0).trim())
    .filter(Boolean)
    .join(" ");
  return { title: lines[top], text, error: /voice error: (.+?)\s*$/m.exec(lines.join("\n"))?.[1] };
}

export default async function voiceLive(context) {
  let pty;
  let Terminal;
  try {
    pty = (await import("node-pty")).default;
    Terminal = (await import("@xterm/headless")).default.Terminal;
  } catch {
    // sem os pacotes fica o ditado em trechos
  }
  const bin = findMuse();
  // No modo de teste (echo) só com a voz falsa do Muse: um teste nunca abre o microfone de verdade.
  const testing = process.env.MUSE_WEB_PROVIDER === "echo" && !process.env.TBH_VOICE_FAKE;
  const available = Boolean(pty && Terminal && bin && !testing);

  let warm = null; // Muse escondido pronto para ouvir
  let current = null; // gravação em andamento
  let idleTimer = null;

  function spawnMuse(folder) {
    const screen = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
    const child = pty.spawn(bin, ["--no-session-log", "--disable-shell", "--disable-write", "--trust-workspace"],
      { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: folder, env: process.env });
    const muse = {
      child,
      alive: true,
      box: () => {
        const buffer = screen.buffer.active;
        return readBox(Array.from({ length: ROWS }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? ""));
      },
      kill() {
        if (!muse.alive) return;
        muse.alive = false;
        // node-pty no Windows: sem isto ele imprime "AttachConsole failed" ao encerrar.
        if (child._agent) child._agent._getConsoleProcessList = () => Promise.resolve([]);
        try {
          child.kill();
        } catch {
          // já tinha saído
        }
      },
    };
    child._agent?.inSocket.on("error", () => {}); // escrever num programa que acabou de sair
    child.onData((data) => screen.write(data));
    screen.onData((data) => muse.alive && child.write(data)); // respostas às perguntas do programa ao terminal
    child.onExit(() => {
      muse.alive = false;
      // Sem isto sobra um conhost.exe quando o programa sai sozinho.
      child._agent?.inSocket.destroy();
      child._agent?._conoutSocketWorker?.dispose();
    });
    return muse;
  }

  async function until(muse, test, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const box = muse.box();
      if (box && test(box)) return box;
      if (!muse.alive || Date.now() > end) return null;
      await sleep(40);
    }
  }

  async function ready() {
    clearTimeout(idleTimer);
    if (!warm?.alive) {
      const folder = path.join(context.data, "voz"); // vazia: o Muse escondido não tem o que ler
      await mkdir(folder, { recursive: true });
      warm = spawnMuse(folder);
    }
    const muse = warm;
    if (!(await until(muse, (box) => IDLE_TITLE.test(box.title), 8000))) {
      muse.kill();
      throw new context.UserError("Não consegui preparar o ditado ao vivo.", 503);
    }
    return muse;
  }

  function rest() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => warm?.kill(), IDLE_MS);
    idleTimer.unref?.();
  }

  function finish(recording) {
    clearInterval(recording.timer);
    recording.muse.kill();
    if (current === recording) current = null;
    rest();
  }

  async function start() {
    if (!available) throw new context.UserError("Ditado ao vivo indisponível.", 501);
    if (current) finish(current);
    const muse = await ready();
    warm = null;
    muse.child.write(ALT_V);
    const box = await until(muse, (b) => b.error || RECORDING_TITLE.test(b.title), 5000);
    if (!box || box.error) {
      muse.kill();
      throw new context.UserError(box?.error ? `O Muse não conseguiu abrir o microfone: ${box.error}` : "O ditado ao vivo não começou.", 503);
    }
    const id = Math.random().toString(36).slice(2, 10);
    const recording = { id, muse, text: "", seen: Date.now(), stopping: false };
    recording.timer = setInterval(() => {
      const now = muse.box();
      if (now && now.text !== recording.text) {
        recording.text = now.text;
        context.emit({ type: "voz-ao-vivo:texto", id, texto: now.text });
      }
      if (recording.stopping) return;
      if (Date.now() - recording.seen > SILENT_MS) return finish(recording);
      if (!muse.alive || now?.error || (now && !RECORDING_TITLE.test(now.title))) {
        context.emit({ type: "voz-ao-vivo:fim", id, texto: recording.text, erro: now?.error ?? null });
        finish(recording);
      }
    }, 100);
    current = recording;
    return { id };
  }

  async function stop({ id }) {
    const recording = current;
    if (!recording || recording.id !== id) return { texto: "" };
    recording.stopping = true;
    recording.muse.child.write(ALT_V);
    // O último pedaço chega um pouco depois: espera a caixa parar de mudar.
    let text = recording.text;
    let stable = Date.now();
    const end = Date.now() + 20_000;
    while (recording.muse.alive && Date.now() < end) {
      await sleep(60);
      const box = recording.muse.box();
      if (!box) continue;
      if (box.text !== text || !IDLE_TITLE.test(box.title)) {
        text = box.text;
        stable = Date.now();
      } else if (Date.now() - stable >= 500) {
        break;
      }
    }
    finish(recording);
    ready().then(rest, () => {}); // deixa outro pronto para a próxima vez
    return { texto: text };
  }

  return {
    routes: {
      "GET /api/voz-ao-vivo/estado": async () => ({ disponivel: available }),
      "POST /api/voz-ao-vivo/preparar": async () => {
        if (available && !current) await ready().then(rest);
        return { disponivel: available };
      },
      "POST /api/voz-ao-vivo/iniciar": start,
      "POST /api/voz-ao-vivo/pulso": async ({ id }) => {
        if (current?.id !== id) return { gravando: false };
        current.seen = Date.now();
        return { gravando: true };
      },
      "POST /api/voz-ao-vivo/parar": stop,
      "POST /api/voz-ao-vivo/cancelar": async ({ id }) => {
        if (current?.id === id) finish(current);
        return {};
      },
    },
    close: async () => {
      clearTimeout(idleTimer);
      if (current) finish(current);
      clearTimeout(idleTimer);
      warm?.kill();
    },
  };
}
