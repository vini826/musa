// Acabamento: caixa no meio, painel e terminal redimensionáveis, detalhe da conversa, microfone, avisos e ajuda.
// Microfone e avisos do Windows são trocados por imitações: o Edge sem tela não tem nenhum dos dois.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

let app;
let browser;
let project;
const PRINTS = process.env.MUSE_WEB_PRINTS;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const box = (selector) => browser.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; })()`);
const menuClick = (text) => browser.evaluate(`[...document.querySelectorAll(".menu-item")].find((b) => b.querySelector(".menu-text").firstChild.textContent === ${JSON.stringify(text)}).click()`);
// Os recursos carregam em ordem; o terminal é o último.
const ready = () => browser.waitFor("document.querySelector('#terminal-toggle') && document.querySelector('#projects .project') && document.querySelector('#mode').textContent");

/** Abre a janela de Configurações numa seção. */
async function settings(section) {
  await browser.press(",", { ctrl: true, code: "Comma" });
  await browser.waitFor("document.querySelector('dialog.settings[open]')");
  await browser.click(`dialog.settings [data-section="${section}"]`);
}
const closeSettings = () => browser.click('dialog.settings [aria-label="Fechar as configurações"]');

async function reload() {
  await browser.evaluate("window.__antes = true");
  await browser.send("Page.reload");
  await browser.waitFor("!window.__antes && document.readyState === 'complete'");
  await ready();
}

async function drag(selector, dx, dy) {
  const from = await box(selector);
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  const mouse = (type, at, extra) => browser.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra });
  await mouse("mouseMoved", { x, y });
  await mouse("mousePressed", { x, y }, { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseMoved", { x: x + dx / 2, y: y + dy / 2 }, { button: "left", buttons: 1 });
  await mouse("mouseMoved", { x: x + dx, y: y + dy }, { button: "left", buttons: 1 });
  await mouse("mouseReleased", { x: x + dx, y: y + dy }, { button: "left", clickCount: 1 });
  await sleep(150);
}

async function print(name) {
  if (!PRINTS) return;
  await mkdir(PRINTS, { recursive: true });
  await sleep(250);
  await browser.screenshot(path.join(PRINTS, `acabamento-${name}.png`));
}

async function send(text) {
  await browser.evaluate("document.querySelector('#input').focus()");
  await browser.type(text);
  await browser.press("Enter");
  await browser.waitFor(`document.querySelector('#transcript').textContent.includes('echo: ${text}') && document.querySelector('#stop').hidden`, 30_000);
}

/** Ações que o modo echo não produz: entram direto na conversa da tela. */
const fakeItems = (suffix) => browser.evaluate(`(async () => {
  const { upsertItem } = await import("/transcript.js");
  upsertItem({ itemId: "r${suffix}", kind: "reasoning", status: "completed", text: "Pensando no pedido." });
  upsertItem({ itemId: "t${suffix}", kind: "toolCall", status: "completed", tool: "bash", args: JSON.stringify({ command: "npm test" }), visibleOutput: "tudo certo" });
  upsertItem({ itemId: "m${suffix}", kind: "agentMessage", status: "completed", text: "Rodei os testes:\\n\\n\`\`\`\\nnpm test\\n\`\`\`" });
})()`);

const rows = () => browser.evaluate(`[...document.querySelectorAll("#transcript details.row")].map((r) => ({ open: r.open, shown: r.offsetHeight > 0, filled: r.children.length > 1 }))`);

before(async () => {
  app = await startApp({ port: 4481 });
  project = await tempFolder("projeto");
  await app.api("projects/add", { path: project.folder });
  browser = await openBrowser();
  // Guarda o canal de eventos da página, para o teste falar como se fosse o servidor.
  await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.EventSource = class extends EventSource { constructor(...a) { super(...a); if (a[0] === '/api/events') window.__events = this; } };",
  });
  await browser.goto(app.url);
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await ready();
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await project?.remove();
});

test("conversa nova tem a caixa no meio; depois da primeira mensagem ela desce", async () => {
  const fresh = await box("#composer");
  assert.ok(fresh.y > 800 * 0.3 && fresh.bottom < 800 * 0.7, `caixa em ${fresh.y}-${fresh.bottom}`);
  await print("conversa-nova");
  await send("ola acabamento");
  const after = await box("#composer");
  assert.ok(after.bottom > 800 - 80, `caixa termina em ${after.bottom}`);
});

test("Ctrl+O muda o detalhe da conversa e a escolha é lembrada", async () => {
  await fakeItems("1");
  assert.deepEqual((await rows()).map((r) => [r.open, r.shown]), [[false, true], [false, true]]);
  assert.equal(await browser.evaluate("document.querySelectorAll('#transcript .code .copy').length"), 1);

  const ctrlO = () => browser.press("o", { ctrl: true, code: "KeyO" });
  await ctrlO(); // detalhado
  assert.deepEqual(await rows(), [{ open: true, shown: true, filled: true }, { open: true, shown: true, filled: true }]);
  await fakeItems("2"); // ação nova já chega aberta
  assert.ok((await rows()).every((r) => r.open && r.filled));
  await print("detalhado");

  await ctrlO(); // resumido
  assert.ok((await rows()).every((r) => !r.shown));
  assert.ok((await box("#transcript .agent:not(.muted)")).height > 0);

  await ctrlO(); // normal
  assert.ok((await rows()).every((r) => !r.open && r.shown));

  await ctrlO();
  await reload();
  assert.equal(await browser.evaluate("document.body.dataset.detail"), "full");
  await settings("conversa");
  await print("configuracoes-conversa");
  assert.equal(await browser.evaluate("document.querySelector('dialog.settings [data-value=full]').getAttribute('aria-pressed')"), "true");
  await browser.click("dialog.settings [data-value=normal]");
  assert.equal(await browser.evaluate("document.body.dataset.detail"), "normal");
  await closeSettings();
});

test("painel da direita muda de largura arrastando e lembra o tamanho", async () => {
  assert.equal(await browser.evaluate("document.querySelector('.resize-panel').hidden"), true);
  await browser.click("#env-toggle");
  await browser.waitFor("!document.querySelector('.resize-panel').hidden");
  assert.equal((await box("#panel")).width, 320);
  await drag(".resize-panel", -100, 0);
  const wider = (await box("#panel")).width;
  assert.ok(wider > 400 && wider < 440, `largura ${wider}`);

  await browser.click("#diff-toggle"); // o painel largo tem o tamanho dele
  await browser.waitFor("document.querySelector('#panel').classList.contains('diff-view')");
  await sleep(200);
  await drag(".resize-panel", 60, 0);
  const diff = (await box("#panel")).width;
  assert.ok(diff > 380 && diff < 460, `largura das alterações ${diff}`);

  await reload();
  await browser.click("#env-toggle");
  await sleep(200);
  assert.equal((await box("#panel")).width, wider);
  await drag(".resize-panel", -2000, 0); // não deixa a conversa sumir
  assert.ok((await box("main")).width >= 359);
  // A caixa de texto se ajusta à largura nova, sem barra de rolagem.
  await browser.waitFor("document.querySelector('#input').scrollHeight <= document.querySelector('#input').clientHeight + 1");
  await browser.evaluate("document.querySelector('.resize-panel').dispatchEvent(new MouseEvent('dblclick'))");
  assert.equal((await box("#panel")).width, 320);
  await browser.click("#env-toggle");
  await browser.waitFor("document.querySelector('.resize-panel').hidden");
});

test("terminal (faixa de baixo) muda de altura arrastando e lembra o tamanho", async () => {
  await browser.click("#terminal-toggle");
  await browser.waitFor("!document.querySelector('#drawer').hidden");
  await sleep(500);
  const start = (await box("#drawer")).height;
  await drag(".terminal-resize", 0, -90);
  const taller = (await box("#drawer")).height;
  assert.ok(Math.abs(taller - start - 90) < 6, `altura foi de ${start} para ${taller}`);
  await print("terminal");
  await reload();
  await browser.waitFor("!document.querySelector('#drawer').hidden");
  await sleep(300);
  assert.equal((await box("#drawer")).height, taller);
  await browser.click("#terminal-toggle");
  await browser.waitFor("document.querySelector('#drawer').hidden");
});

test("o microfone escolhido é o que a gravação pede", async () => {
  await browser.evaluate(`(() => {
    window.__asked = [];
    window.__plugged = true;
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: "audioinput", deviceId: "default", label: "Padrão" },
      { kind: "audioinput", deviceId: "a1", label: "Microfone do notebook" },
      { kind: "audioinput", deviceId: "b2", label: "Headset USB" },
      { kind: "videoinput", deviceId: "cam", label: "Câmera" },
    ];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.__asked.push(constraints.audio);
      // Para aqui, sem gravar: basta saber o que foi pedido.
      throw new DOMException("teste", constraints.audio.deviceId && !window.__plugged ? "OverconstrainedError" : "NotAllowedError");
    };
  })()`);
  await settings("voz");
  await browser.click("dialog.settings .setting-mic");
  await browser.waitFor("document.querySelector('.menu')?.textContent.includes('Headset USB')");
  await print("microfone");
  assert.equal(await browser.evaluate("document.querySelector('.menu').textContent.includes('Câmera')"), false);
  await menuClick("Headset USB"); // o menu funciona dentro da janela
  assert.equal(await browser.evaluate("document.querySelector('dialog.settings .setting-mic').textContent"), "Headset USB");
  await closeSettings();
  await browser.click("#mic");
  await browser.waitFor("window.__asked.length === 1");
  assert.deepEqual(await browser.evaluate("window.__asked[0].deviceId"), { exact: "b2" });
  assert.equal(await browser.evaluate("window.__asked[0].echoCancellation"), true);

  // Desligado: cai no microfone padrão.
  await browser.evaluate("window.__asked = []; window.__plugged = false; document.querySelector('#mic').click()");
  await browser.waitFor("window.__asked.length === 2");
  assert.equal(await browser.evaluate("window.__asked[1].deviceId === undefined"), true);
});

test("avisa do Windows só quando ligado e com a janela em segundo plano", async () => {
  await browser.evaluate(`(() => {
    window.__notes = [];
    window.__permissions = 0;
    window.__focus = true;
    document.hasFocus = () => window.__focus;
    window.Notification = class {
      static permission = "default";
      static async requestPermission() { window.__permissions += 1; this.permission = "granted"; return "granted"; }
      constructor(title, options) { window.__notes.push({ title, body: options.body }); }
    };
  })()`);
  assert.equal(await browser.evaluate("window.__permissions"), 0, "não pede permissão sozinho");
  await settings("notificacoes");
  await browser.click("dialog.settings .switch");
  await browser.waitFor("window.__notes.length === 1"); // "Avisos ligados"
  await closeSettings();
  assert.equal(await browser.evaluate("window.__permissions"), 1);

  // Os avisos entram pelo mesmo canal do servidor (o modo echo não pede aprovação e termina rápido demais).
  const titles = await browser.evaluate(`(() => {
    const approval = { approvalId: "x", requirement: { sourceIndex: 0 }, subject: { kind: "shell", command: "dir" }, choices: [] };
    let rev = 0;
    const tell = (sessionId, extra) => window.__events.onmessage({ data: JSON.stringify({
      type: "session", sessionId, rev: ++rev, items: [],
      meta: { running: true, approvals: [], questions: [], queued: [], todo: [], title: "Teste", ...extra },
    }) });
    window.__notes = [];
    window.__focus = false;
    tell("s1");
    tell("s1", { approvals: [approval] });
    tell("s1", { approvals: [approval] }); // o mesmo pedido não repete
    tell("s1", { questions: [{ userInputId: "q", questions: [] }] });
    tell("s1", { running: false, queued: [{ turnId: "t", text: "na fila" }] }); // ainda tem fila: não terminou
    tell("s1");
    tell("s1", { running: false });
    window.__focus = true; // olhando para a janela: nada
    tell("s2", { approvals: [approval] });
    return window.__notes.map((n) => n.title + " | " + n.body);
  })()`);
  assert.deepEqual(titles, ["O Muse precisa da sua aprovação | Teste", "O Muse fez uma pergunta | Teste", "O Muse terminou | Teste"]);

  await settings("notificacoes");
  await browser.click("dialog.settings .switch"); // desliga
  await closeSettings();
  await browser.evaluate("window.__notes = []; window.__focus = false");
  await browser.evaluate(`window.__events.onmessage({ data: JSON.stringify({ type: "session", sessionId: "s3", rev: 1, items: [], meta: { running: true, approvals: [], questions: [{ userInputId: "z", questions: [] }], queued: [] } }) })`);
  assert.equal(await browser.evaluate("window.__notes.length"), 0);
});

test("a ajuda mostra os atalhos novos e os comandos", async () => {
  await browser.click("#help-toggle");
  const text = await browser.evaluate("document.querySelector('#help').textContent");
  assert.match(text, /Ctrl O/);
  assert.match(text, /\/detalhe/);
  assert.match(text, /Configurações/);
  await print("ajuda");
  await browser.click("#help-close");
  assert.deepEqual(browser.errors, []);
});
