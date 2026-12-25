// Liga e desliga o servidor do Muse Web (server.mjs) em segundo plano, sem janela preta.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import path from "node:path";

/** Caminho completo do Node: só "node" poderia achar um arquivo plantado em outra pasta. */
export function findNode(env = process.env) {
  if (env.MUSE_WEB_NODE) return env.MUSE_WEB_NODE;
  const name = process.platform === "win32" ? "node.exe" : "node";
  const folders = (env.PATH ?? env.Path ?? "").split(path.delimiter).map((dir) => dir.replace(/^"|"$/g, ""));
  if (env.ProgramFiles) folders.push(path.join(env.ProgramFiles, "nodejs"));
  return folders.filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, name)).find((file) => existsSync(file));
}

/**
 * Devolve { url, stop, exited }. O canal com o programa fica aberto o tempo todo: quando ele fecha,
 * até por uma falha do programa, o servidor encerra o Muse e sai sozinho.
 */
export function startServer({ folder, log, onExit }) {
  const node = findNode();
  if (!node) return Promise.reject(new Error("Não encontrei o Node.js neste computador. Instale o Node.js 20 ou mais novo e abra de novo."));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // senão o terminal do Muse Web não conseguiria abrir outros programas em Electron
  const child = spawn(node, ["server.mjs", "--no-open"], { cwd: folder, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const file = createWriteStream(log);
  file.on("error", () => {}); // inclui texto que chegue depois do fim
  let tail = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      file.write(chunk);
      tail = (tail + chunk).slice(-1500);
    });
  }
  // "exit", e não "close": o fim dos canais de texto pode demorar ou nem chegar.
  const exited = new Promise((resolve) => child.once("exit", resolve));

  return new Promise((resolve, reject) => {
    let ready = false;
    let stopping = false;
    const slow = setTimeout(() => {
      child.kill();
      reject(new Error(`O servidor da Musa não respondeu.\n${tail}`));
    }, 30_000);
    const stop = async () => {
      stopping = true;
      if (child.connected) child.disconnect();
      const force = setTimeout(() => child.kill(), 8000);
      await exited;
      clearTimeout(force);
    };
    child.once("error", (error) => {
      clearTimeout(slow);
      reject(new Error(`Não consegui iniciar o Node.js: ${error.message}`));
    });
    child.on("message", (message) => {
      clearTimeout(slow);
      if (message.type === "pronto") {
        ready = true;
        resolve({ url: message.url, entrada: message.entrada ?? message.url, stop, exited });
      } else if (message.type === "ja-aberto") {
        reject(Object.assign(new Error("A Musa já está aberta de outro jeito."), { code: "JA_ABERTO" }));
      }
    });
    exited.then(() => {
      clearTimeout(slow);
      setTimeout(() => file.end(), 500);
      if (!ready) reject(new Error(`O servidor da Musa não iniciou.\n${tail}`));
      else if (!stopping) onExit?.();
    });
  });
}
