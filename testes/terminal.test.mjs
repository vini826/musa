// Terminal embutido: rotas, segurança, fim dos processos e a tela.
// Os comandos rodam num PowerShell de verdade, sempre em pasta temporária. O APPDATA é trocado para
// o histórico do PowerShell de quem usa o computador não receber os comandos do teste.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import terminalFeature from "../recursos/terminal.mjs";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const WINDOWS = process.platform === "win32";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Não aconteceu: ${label}`);
    await sleep(100);
  }
}

/** Processos de apoio do console (um por terminal) que são filhos deste processo. */
const consoles = () => Number(execFileSync("powershell.exe", ["-NoProfile", "-Command",
  `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='conhost.exe'" | Where-Object CommandLine -match 'headless').Count`]).toString().trim());

describe("terminal: processos", () => {
  let folder;
  let appdata;
  let feature;
  let previousAppData;
  const messages = [];
  const screen = (id) => messages.filter((m) => m.id === id && (m.type === "sync" || m.type === "data")).map((m) => m.screen ?? m.data).join("");

  before(async () => {
    folder = await tempFolder("terminal");
    appdata = await tempFolder("appdata");
    previousAppData = process.env.APPDATA;
    process.env.APPDATA = appdata.folder;
    feature = terminalFeature({
      UserError: class extends Error {},
      rootFor: async () => folder.folder,
      sse: () => ({ send: (m) => messages.push(m), onClose: () => {}, end: () => {} }),
    });
    feature.raw["GET /api/terminal/stream"]({}, {});
  });

  after(async () => {
    await feature.close();
    process.env.APPDATA = previousAppData;
    await sleep(1000);
    await folder.remove();
    await appdata.remove();
  });

  const call = (route, body) => feature.routes[`POST /api/terminal/${route}`](body);

  async function open() {
    const id = randomUUID();
    await call("create", { id, project: "x", cols: 100, rows: 24 });
    await until(() => /PS [^\n]*>|\$ /.test(screen(id)), "prompt do terminal");
    return id;
  }

  test("\"exit\" fecha o terminal sem deixar processo para trás", { skip: !WINDOWS }, async () => {
    const id = await open();
    await call("input", { id, data: "exit\r" });
    await until(() => messages.some((m) => m.type === "removed" && m.id === id), "aba removida");
    assert.deepEqual((await feature.routes["GET /api/terminal/list"]()).terminals, []);
    await until(() => consoles() === 0, "conhost encerrado", 15_000);
  });

  test("saída com erro mantém a tela e o código", async () => {
    const id = await open();
    await call("input", { id, data: "exit 7\r" });
    await until(() => messages.some((m) => m.type === "exit" && m.id === id && m.exit === 7), "aviso de saída");
    await call("close", { id });
  });

  test("um comando que despeja muito texto chega até o fim", async () => {
    const id = await open();
    await call("input", { id, data: "node -e \"for (let i = 0; i < 60000; i++) console.log(i, 'x'.repeat(80)); console.log('ACA' + 'BOU')\"\r" });
    await until(() => messages.findLast((m) => m.id === id && m.type === "data" && m.data.includes("ACABOU")), "fim da saída", 90_000);
    await call("close", { id });
  });

  test("encerrar o programa encerra também o que rodava dentro, até quem ignora o aviso", async () => {
    await writeFile(path.join(folder.folder, "teimoso.js"),
      "for (const s of ['SIGHUP','SIGINT','SIGTERM','SIGBREAK']) process.on(s, () => {}); console.log('PID=' + process.pid + ';'); setInterval(() => {}, 1000);");
    const id = await open();
    await call("input", { id, data: "node teimoso.js\r" });
    const pid = Number(await until(() => /PID=(\d+);/.exec(screen(id))?.[1], "programa rodando"));
    assert.ok(alive(pid));
    await feature.close();
    await until(() => !alive(pid), "programa encerrado", 30_000);
  });
});

describe("terminal: no programa", () => {
  let app;
  let browser;
  let project;
  let appdata;

  before(async () => {
    appdata = await tempFolder("appdata");
    project = await tempFolder("projeto");
    app = await startApp({ port: 4401, env: { APPDATA: appdata.folder } });
    await app.api("projects/add", { path: project.folder });
    browser = await openBrowser(app.url);
    await chooseProject();
  });

  /** Escolhe a pasta do teste no menu: a tela pode abrir em outro projeto, com conversa mais recente. */
  async function chooseProject() {
    const name = JSON.stringify(path.basename(project.folder));
    await browser.waitFor(`document.querySelector("#terminal-toggle") && document.querySelector("#projects .project")`);
    await browser.click("#folder");
    await browser.evaluate(`[...document.querySelectorAll(".menu-item")].find((b) => b.textContent.includes(${name})).click()`);
    await browser.waitFor(`document.querySelector("#folder").textContent.includes(${name})`);
  }

  after(async () => {
    await browser?.close();
    await app?.stop();
    await sleep(1000);
    await project?.remove();
    await appdata?.remove();
  });

  const list = async () => (await app.api("terminal/list")).terminals;
  const ACTIVE = ".terminal-view:not([hidden])";
  const text = `(document.querySelector("${ACTIVE} .xterm-rows")?.innerText ?? "").replaceAll("\\u00a0", " ")`;
  const shows = (part) => browser.waitFor(`${text}.includes(${JSON.stringify(part)})`, 20_000);
  const prompt = () => browser.waitFor(`/PS [^\\n]*>\\s*$/.test(${text}.trimEnd())`, 20_000);
  async function run(command) {
    await browser.type(command);
    await browser.press("Enter");
  }
  /** O apoio não informa o código da tecla, de que o xterm precisa para Ctrl+letra. */
  async function ctrl(letter) {
    const base = { key: letter, code: `Key${letter.toUpperCase()}`, modifiers: 2, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) };
    await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
  const shortcut = () => browser.press("`", { ctrl: true, code: "Backquote" });

  test("só a própria tela alcança o terminal, e GET não cria nem digita", async () => {
    for (const route of ["create", "input", "close", "resize"]) {
      await assert.rejects(app.api(`terminal/${route}`), { status: 404 });
    }
    const post = (headers) => fetch(`${app.url}/api/terminal/create`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ id: randomUUID() }),
    });
    assert.equal((await post({})).status, 403);
    assert.equal((await post({ cookie: app.cookie, origin: "http://outro.exemplo" })).status, 403);
    assert.equal((await fetch(`${app.url}/api/terminal/stream`)).status, 403);
    // pasta que não está na lista de projetos
    await assert.rejects(app.api("terminal/create", { id: randomUUID(), project: "C:\\Windows" }), { status: 404 });
    assert.deepEqual(await list(), []);
  });

  test("Ctrl+` abre o terminal na pasta do projeto e roda um comando", async () => {
    await shortcut();
    await browser.waitFor("!document.querySelector('#drawer').hidden");
    await prompt();
    const [terminal] = await list();
    assert.equal(path.basename(terminal.root), path.basename(project.folder));
    await run("\"soma=$(40+2)\"; Set-Content marca.txt ok");
    await shows("soma=42");
    await until(() => existsSync(path.join(project.folder, "marca.txt")), "arquivo criado na pasta do projeto");
  });

  test("Ctrl+C interrompe o comando", { skip: !WINDOWS }, async () => {
    await run("ping -t 127.0.0.1");
    await shows("127.0.0.1:");
    await sleep(500);
    await ctrl("c");
    await prompt();
    await run("\"depois=$(1+1)\"");
    await shows("depois=2");
  });

  test("colar e copiar", async () => {
    await browser.evaluate(`(() => {
      const data = new DataTransfer();
      data.setData("text/plain", '"colado=$(6*7)"');
      document.querySelector("${ACTIVE} textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    })()`);
    await browser.press("Enter");
    await shows("colado=42");
    await run("clear; 'palavraunica'");
    await shows("palavraunica");
    await sleep(300);
    await browser.evaluate("window.copied = null; navigator.clipboard.writeText = async (t) => { window.copied = t; }");
    const at = await browser.evaluate(`(() => {
      const row = [...document.querySelectorAll("${ACTIVE} .xterm-rows > div")].find((r) => r.innerText.trim() === "palavraunica");
      const box = row.getBoundingClientRect();
      return { x: box.left + 30, y: box.top + box.height / 2 };
    })()`);
    for (const clickCount of [1, 2]) {
      await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount, ...at });
      await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount, ...at });
    }
    await ctrl("c");
    assert.equal(await browser.waitFor("window.copied"), "palavraunica");
  });

  test("continua rodando com a faixa fechada", async () => {
    await run("Start-Sleep 2; Set-Content depois.txt ok; \"fim=$(2+3)\"");
    await sleep(300);
    await shortcut();
    await browser.waitFor("document.querySelector('#drawer').hidden && document.activeElement.id === 'input'");
    await until(() => existsSync(path.join(project.folder, "depois.txt")), "comando terminou escondido");
    await shortcut();
    await shows("fim=5");
    assert.equal((await list()).length, 1);
  });

  test("recarregar a página não perde o que estava na tela", async () => {
    await browser.goto(app.url);
    await browser.waitFor("document.querySelector('#drawer') && !document.querySelector('#drawer').hidden");
    await shows("fim=5");
    assert.equal((await list()).length, 1);
    // sem repetir: cada linha aparece uma vez só
    assert.equal(await browser.evaluate(`${text}.split("\\n").filter((line) => line.trim() === "fim=5").length`), 1);
    await chooseProject(); // a página recarregada volta ao projeto padrão
  });

  test("com a aba do navegador escondida solta a conexão e, ao voltar, mostra o que aconteceu", async () => {
    const visibility = (hidden) => browser.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event("visibilitychange"))`);
    await visibility(true);
    const [{ id }] = await list();
    await app.api("terminal/input", { id, data: "\"oculta=$(8*8)\"\r" });
    await sleep(1500);
    assert.ok(!(await browser.evaluate(text)).includes("oculta=64"));
    await visibility(false);
    await shows("oculta=64");
    assert.equal(await browser.evaluate(`${text}.split("\\n").filter((line) => line.trim() === "oculta=64").length`), 1);
  });

  test("o tamanho acompanha a janela e a altura ajustável", async () => {
    await browser.evaluate(`document.querySelector("${ACTIVE} textarea").focus()`);
    const before = (await list())[0];
    const height = () => browser.evaluate("document.querySelector('#drawer').getBoundingClientRect().height");
    const first = await height();
    await browser.evaluate("document.querySelector('.terminal-resize').focus()");
    for (let i = 0; i < 4; i += 1) await browser.press("ArrowUp");
    assert.ok((await height()) > first + 60);
    await until(async () => (await list())[0].rows > before.rows, "mais linhas");
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
    await until(async () => (await list())[0].cols < before.cols, "menos colunas");
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await until(async () => (await list())[0].cols === before.cols, "colunas de volta");
  });

  test("várias abas, e fechar uma encerra o que rodava nela", async () => {
    await browser.click(".terminal-bar > [aria-label='Novo terminal']");
    await until(async () => (await list()).length === 2, "segundo terminal");
    await prompt();
    assert.equal(await browser.evaluate("document.querySelectorAll('.terminal-tab').length"), 2);
    await writeFile(path.join(project.folder, "servidor.js"),
      "require('node:fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000);");
    await run("node servidor.js");
    const pid = Number(await until(() => readFile(path.join(project.folder, "pid.txt"), "utf8").catch(() => ""), "programa rodando"));
    await browser.click(".terminal-tab.active .terminal-close");
    await until(async () => (await list()).length === 1, "aba encerrada");
    await until(() => !alive(pid), "programa encerrado", 30_000);
    await shows("fim=5");
  });

  test("\"exit\" na última aba fecha a faixa, e /terminal abre outra", async () => {
    await browser.evaluate(`document.querySelector("${ACTIVE} textarea").focus()`);
    await run("exit");
    await browser.waitFor("document.querySelector('#drawer').hidden && !document.querySelector('.terminal-tab')", 20_000);
    assert.deepEqual(await list(), []);
    await browser.evaluate("document.querySelector('#input').focus()");
    await browser.type("/terminal");
    await browser.press("Enter");
    await browser.waitFor("!document.querySelector('#drawer').hidden", 10_000);
    await prompt();
    assert.equal((await list()).length, 1);
  });

  test("sem erros na tela nem no servidor", () => {
    assert.deepEqual(browser.errors, []);
    assert.doesNotMatch(app.log(), /AttachConsole|Error|não carregou/);
  });
});
