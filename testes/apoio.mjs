// Apoio aos testes: sobe um Muse Web só de teste (modo echo, dados à parte) e um Edge sem tela só dele.
// Sem dependências. Nunca usa a porta 4317 nem a pasta de dados de quem usa o programa.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enter, readKey } from "../chave.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const entered = new Map(); // endereço de cada Muse Web de teste → cookie, para o Edge entrar

/** Pasta vazia que some no fim. */
export async function tempFolder(label = "teste") {
  const folder = await mkdtemp(path.join(tmpdir(), `muse-web-${label}-`));
  return { folder, remove: () => rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}) };
}

/** `env` pode trocar o provedor: { MUSE_WEB_PROVIDER: "" } usa o Muse de verdade (gasta uso). */
export async function startApp({ port, env = {} }) {
  const data = await tempFolder("dados");
  const child = spawn(process.execPath, ["server.mjs", "--no-open"], {
    cwd: ROOT,
    // XDG_DATA_HOME à parte: sem isso, o servidor de teste lista as conversas reais deste computador.
    env: { ...process.env, PORT: String(port), MUSE_WEB_DATA: data.folder, XDG_DATA_HOME: path.join(data.folder, "xdg"), MUSE_WEB_PROVIDER: "echo", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; !log.includes("Musa em"); i += 1) {
    if (i > 100 || child.exitCode !== null) throw new Error(`O servidor não subiu:\n${log}`);
    await sleep(100);
  }
  const cookie = await enter(readKey(data.folder), port);
  entered.set(url, cookie);

  async function api(route, body) {
    const response = await fetch(`${url}/api/${route}`, body === undefined
      ? { headers: { cookie } }
      : { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
  }

  return {
    url, cookie, api, data: data.folder,
    log: () => log,
    async stop() {
      child.kill();
      await sleep(400);
      await data.remove();
    },
  };
}

const EDGE = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
  .filter(Boolean)
  .map((dir) => path.join(dir, "Microsoft", "Edge", "Application", "msedge.exe"))
  .find((file) => existsSync(file));

/** Edge sem tela, comandado pelo protocolo de depuração. Cada teste tem o seu. */
export async function openBrowser(url, { width = 1280, height = 800 } = {}) {
  const profile = await tempFolder("edge");
  const child = spawn(process.env.MUSE_WEB_BROWSER || EDGE, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile.folder}`,
    "--no-first-run", "--disable-gpu", `--window-size=${width},${height}`, "about:blank",
  ], { stdio: "ignore" });

  let port;
  for (let i = 0; !port; i += 1) {
    if (i > 150) throw new Error("O Edge não respondeu.");
    await sleep(100);
    port = await readFile(path.join(profile.folder, "DevToolsActivePort"), "utf8").then((t) => t.split("\n")[0], () => undefined);
  }
  const page = await control(port);
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const browser = {
    ...page,
    async close() {
      page.disconnect();
      child.kill();
      await sleep(500);
      await profile.remove();
    },
  };
  if (url) await browser.goto(url);
  return browser;
}

/** Comanda, pela porta de depuração, a página de um Edge ou do programa (Electron). */
export async function control(port) {
  let target;
  for (let i = 0; !target && i < 50; i += 1) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === "page");
    if (!target) await sleep(100);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  let next = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      return message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    }
    if (message.method === "Runtime.exceptionThrown") {
      const detail = message.params.exceptionDetails;
      errors.push(detail.exception?.description ?? detail.text);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      errors.push(message.params.args.map((a) => a.value ?? a.description).join(" "));
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") errors.push(message.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    next += 1;
    waiting.set(next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");

  async function evaluate(expression) {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  /** Espera até a expressão ser verdadeira e devolve o valor. */
  async function waitFor(expression, timeout = 10_000) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await evaluate(expression).catch(() => undefined);
      if (value) return value;
      if (Date.now() > end) throw new Error(`Não aconteceu: ${expression}`);
      await sleep(100);
    }
  }
  const press = async (key, { ctrl = false, shift = false, alt = false, code = key } = {}) => {
    const modifiers = (alt ? 1 : 0) + (ctrl ? 2 : 0) + (shift ? 8 : 0);
    const text = key === "Enter" ? "\r" : undefined;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, modifiers, text, windowsVirtualKeyCode: key === "Enter" ? 13 : key === "Escape" ? 27 : undefined });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers });
  };

  const page = {
    errors, evaluate, waitFor, press, send,
    async goto(address) {
      const { origin } = new URL(address);
      const [name, value] = entered.get(origin)?.split("=") ?? [];
      if (value) await send("Network.setCookie", { url: origin, name, value, httpOnly: true, sameSite: "Strict" });
      await send("Page.navigate", { url: address });
      await waitFor("document.readyState === 'complete'");
    },
    click: (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`),
    async type(text) {
      await send("Input.insertText", { text });
    },
    async screenshot(file) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(file, Buffer.from(data, "base64"));
      return file;
    },
    disconnect: () => socket.close(),
  };
  return page;
}
