// Painel com abas, busca (Ctrl+K), janela de Configurações, controle de raciocínio e o pedido do Muse
// que nenhuma janela pode esconder. O modo echo não grava conversas, não tem níveis de raciocínio nem pede
// aprovação: a lista de conversas, o catálogo de modelos e os eventos de pedido são imitados.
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
const run = (expression) => browser.evaluate(expression);
const click = (selector) => browser.click(selector);
const wait = (expression) => browser.waitFor(expression);
const ready = () => wait("document.querySelector('#terminal-toggle') && document.querySelector('#projects .project') && document.querySelector('#mode').textContent && !document.querySelector('#effort').hidden");

async function print(name) {
  if (!PRINTS) return;
  await mkdir(PRINTS, { recursive: true });
  await sleep(350);
  await browser.screenshot(path.join(PRINTS, `janelas-${name}.png`));
}

const theme = (value) => browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const tabs = () => run("[...document.querySelectorAll('#panel [role=tab]')].map((t) => t.dataset.tab + (t.getAttribute('aria-selected') === 'true' ? '*' : ''))");
const menuClick = (text) => run(`[...document.querySelectorAll(".menu-item")].find((b) => b.querySelector(".menu-text").firstChild.textContent === ${JSON.stringify(text)}).click()`);

async function send(text) {
  await run("document.querySelector('#input').focus()");
  await browser.type(text);
  await browser.press("Enter");
  await wait(`document.querySelector('#transcript').textContent.includes('echo: ${text}') && document.querySelector('#stop').hidden`);
}

/** Um pedido de aprovação como se viesse do servidor, na conversa da tela. */
const fakeRequest = (id) => run(`window.__events.onmessage({ data: JSON.stringify({
  type: "session", sessionId: location.hash.slice(1), rev: 1e9 + ${id}, items: [],
  meta: { running: true, todo: [], queued: [], questions: [], approvals: [{
    approvalId: "a${id}", requirement: { sourceIndex: 0 }, toolName: "shell", rawArgs: "{}",
    subject: { kind: "shellCommand", command: "dir", stages: [] },
    choices: [{ choiceId: "n", decision: "denied" }, { choiceId: "y", decision: "approved" }],
  }] },
}) })`);

before(async () => {
  app = await startApp({ port: 4495 });
  project = await tempFolder("loja-azul");
  await app.api("projects/add", { path: project.folder });
  const saved = (sessionId, title, minutes, noFolder) => ({
    sessionId, title, at: new Date(Date.now() - minutes * 60_000).toISOString(), status: "idle", attention: [],
    workspaceRoot: noFolder ? "C:\\x\\Musa\\2026-01-01" : project.folder, noFolder,
  });
  const sessions = [saved("velha", "Arrumar o cabeçalho", 90), saved("nova", "Trocar o rodapé", 5), saved("solta", "Lista de compras", 200, true)];
  browser = await openBrowser();
  await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.EventSource = class extends EventSource { constructor(...a) { super(...a); if (a[0] === '/api/events') window.__events = this; } };
      const real = window.fetch;
      const answer = (data) => new Response(JSON.stringify(data));
      const saved = ${JSON.stringify(sessions)};
      window.fetch = async (url, options) => {
        if (url === "/api/models") return answer({ models: [{ id: "muse-spark-1-1", label: "muse-spark-1-1", isDefault: true, efforts: ["minimal", "low", "medium", "high"], defaultEffort: "medium" }] });
        if (url === "/api/overview") {
          const data = await (await real(url, options)).json();
          return answer({ ...data, sessions: saved });
        }
        const asked = url === "/api/session/open" && saved.find((one) => one.sessionId === JSON.parse(options.body).sessionId);
        if (!asked) return real(url, options);
        return answer({ sessionId: asked.sessionId, rev: 1, items: [], meta: { running: false, approvals: [], questions: [], queued: [], todo: [], title: asked.title, workspaceRoot: asked.workspaceRoot } });
      };
      localStorage.setItem("muse-web:modelId", "muse-spark-1-1");`,
  });
  await browser.goto(app.url);
  await theme("dark");
  await ready();
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await project?.remove();
});

test("o raciocínio é um controle deslizante de mais rápido a mais inteligente", async () => {
  assert.equal(await run("document.querySelector('#effort').textContent"), "Médio");
  await browser.press("e", { ctrl: true, shift: true, code: "KeyE" });
  await wait("document.querySelector('.menu-effort input[type=range]') && document.activeElement.type === 'range'");
  const text = await run("document.querySelector('.menu-effort').textContent");
  assert.match(text, /Mais rápido/);
  assert.match(text, /Mais inteligente/);
  assert.match(text, /Médio \(padrão\)/);
  assert.equal(await run("document.querySelectorAll('.effort-dots i').length"), 4);
  await print("raciocinio");
  const arrow = async (key, code) => {
    for (const type of ["rawKeyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
  };
  await arrow("ArrowRight", 39);
  await wait("document.querySelector('#effort').textContent === 'Alto'");
  await arrow("ArrowDown", 40); // as setas para cima e para baixo também são do controle
  await wait("document.querySelector('#effort').textContent === 'Médio'");
  await browser.press("Escape");
  await wait("!document.querySelector('.menu')");
});

test("um painel só, com abas e +; os botões e atalhos continuam", async () => {
  await send("primeira conversa do painel");
  await click("#env-toggle");
  await browser.press("d", { ctrl: true, shift: true, code: "KeyD" });
  assert.deepEqual(await tabs(), ["env", "diff*"]);
  await click("#panel .panel-add");
  await wait("document.querySelector('.menu')?.textContent.includes('Conversa paralela')");
  const offered = await run("document.querySelector('.menu').textContent");
  for (const name of ["Alterações", "Detalhes", "Arquivos", "Plano", "Navegador", "Tarefas", "Terminal"]) assert.ok(offered.includes(name), name);
  await print("menu-mais");
  await menuClick("Arquivos");
  await wait("document.querySelector('#panel .arq')");
  assert.deepEqual(await tabs(), ["env", "diff", "arquivos*"]);
  assert.equal(await run("[...document.querySelectorAll('#panel [role=tab] use')].every((u) => document.querySelector(u.getAttribute('href')))"), true, "toda aba tem ícone");
  await print("abas");

  await click('#panel [role=tab][data-tab="env"]');
  assert.deepEqual(await tabs(), ["env*", "diff", "arquivos"]);
  await click('#panel [aria-label="Fechar a aba Detalhes"]');
  assert.deepEqual(await tabs(), ["diff*", "arquivos"]);

  // O botão do topo esconde e volta com as mesmas abas; o atalho da aba na tela fecha.
  await click("#panel-toggle");
  assert.equal(await run("document.querySelector('#panel').hidden"), true);
  await click("#panel-toggle");
  assert.deepEqual(await tabs(), ["diff*", "arquivos"]);
  await browser.press("d", { ctrl: true, shift: true, code: "KeyD" });
  assert.equal(await run("document.querySelector('#panel').hidden"), true);

  await click("#panel-toggle");
  await click("#panel .panel-add");
  await menuClick("Plano");
  await wait("document.querySelector('#panel .panel-body').textContent.includes('Nenhum plano')");
  await click("#panel [aria-label='Fechar painel']");
  assert.equal(await run("document.querySelector('#panel').hidden"), true);
});

test("Ctrl+K pesquisa numa caixa flutuante, por título ou pasta, com setas e Enter", async () => {
  await browser.press("k", { ctrl: true, code: "KeyK" });
  await wait("document.querySelector('#finder[open]') && document.activeElement.id === 'finder-input'");
  const rows = () => run("[...document.querySelectorAll('#finder-list [role=option]')].map((r) => r.querySelector('.finder-title').textContent + (r.getAttribute('aria-selected') === 'true' ? '*' : ''))");
  assert.deepEqual(await rows(), ["Trocar o rodapé*", "Arrumar o cabeçalho", "Lista de compras"]);
  const places = await run("[...document.querySelectorAll('.finder-where')].map((w) => w.textContent)");
  assert.ok(places[0].startsWith("muse-web-loja-azul"), "mostra a pasta");
  assert.equal(places[2], "Nenhuma pasta");
  await print("busca");

  await browser.press("ArrowDown");
  assert.deepEqual(await rows(), ["Trocar o rodapé", "Arrumar o cabeçalho*", "Lista de compras"]);
  await browser.press("ArrowUp");
  await browser.press("ArrowUp"); // dá a volta
  assert.deepEqual(await rows(), ["Trocar o rodapé", "Arrumar o cabeçalho", "Lista de compras*"]);
  await browser.type("CABECALHO"); // sem acento e em maiúsculas
  assert.deepEqual(await rows(), ["Arrumar o cabeçalho*"]);
  await browser.press("Enter");
  await wait("!document.querySelector('#finder[open]') && location.hash === '#velha'");

  await click("#search-toggle");
  await browser.type("loja-azul"); // pelo nome da pasta
  assert.equal((await rows()).length, 2);
  await browser.press("k", { ctrl: true, code: "KeyK" });
  await wait("!document.querySelector('#finder[open]')");
  await click("#new");
});

test("Configurações: seções, busca, aparência lembrada, pasta só para ver e sem modo de permissão", async () => {
  await click("#account");
  await menuClick("Configurações");
  await wait("document.querySelector('dialog.settings[open]')");
  const dialog = () => run("document.querySelector('dialog.settings').textContent");
  assert.deepEqual(await run("[...document.querySelectorAll('.settings-tab')].map((b) => b.textContent)"), ["Geral", "Aparência", "Conversa", "Voz", "Notificações", "Conversas apagadas", "Uso"]);
  await wait("document.querySelector('.setting-path')?.textContent.endsWith('Musa')");
  await click("dialog.settings .setting-line .button"); // ainda não há conversa sem pasta: não abre nada
  await wait("document.querySelector('.setting-problem:not([hidden])')?.textContent.includes('ainda não existe')");
  await print("config-geral");

  await click('dialog.settings [data-section="aparencia"]');
  await click("dialog.settings [data-value=claro]");
  await click("dialog.settings [data-value=larga]");
  await click("dialog.settings [data-value=grande]");
  const look = "[getComputedStyle(document.documentElement).colorScheme, getComputedStyle(document.querySelector('#transcript')).maxWidth, getComputedStyle(document.querySelector('#transcript')).fontSize]";
  assert.deepEqual(await run(look), ["light", "936px", "17px"]);
  await print("config-aparencia-clara");

  await run("document.querySelector('.settings-search').focus()");
  await browser.type("microfone");
  assert.match(await dialog(), /Resultados/);
  assert.ok(await run("Boolean(document.querySelector('dialog.settings .setting-mic'))"));
  assert.equal(await run("document.querySelectorAll('.settings-body .setting').length"), 1);
  await run("document.querySelector('.settings-search').select()");
  await browser.type("permiss");
  assert.match(await dialog(), /Nada encontrado/);
  for (const section of ["geral", "aparencia", "conversa", "voz", "notificacoes", "uso"]) {
    await click(`dialog.settings [data-section="${section}"]`);
    assert.doesNotMatch(await dialog(), /Ignorar permissões/);
  }
  await wait("document.querySelector('.setting-usage').textContent.includes('uso')");
  await browser.press("Escape");
  await wait("!document.querySelector('dialog.settings')");

  await run("window.__antes = true");
  await browser.send("Page.reload");
  await wait("!window.__antes && document.readyState === 'complete'");
  await ready();
  await wait(`${look}.join() === "light,936px,17px"`);
  await browser.press(",", { ctrl: true, code: "Comma" });
  await wait("document.querySelector('dialog.settings[open]')");
  await click('dialog.settings [data-section="aparencia"]');
  for (const value of ["sistema", "estreita", "padrao"]) await click(`dialog.settings [data-value=${value}]`);
  await browser.press(",", { ctrl: true, code: "Comma" });
  await wait("!document.querySelector('dialog.settings')");
});

test("um pedido do Muse não fica atrás da busca, das configurações nem do painel", async () => {
  await click("#new");
  await send("conversa do pedido");
  await browser.press(",", { ctrl: true, code: "Comma" });
  await wait("document.querySelector('dialog.settings[open]')");
  await fakeRequest(1);
  await wait("!document.querySelector('dialog.settings') && document.querySelector('#pending .approval')");

  // Aberta com o pedido já esperando, a janela avisa e leva de volta a ele.
  await browser.press("k", { ctrl: true, code: "KeyK" });
  await wait("document.querySelector('#finder[open] .waiting-note')");
  await click("#finder .waiting-note button");
  await wait("!document.querySelector('#finder[open]')");
  await browser.press("k", { ctrl: true, code: "KeyK" });
  await fakeRequest(2);
  await wait("!document.querySelector('#finder[open]')");

  // Janela estreita: o painel passa por cima da conversa, mas o pedido fica na frente dele.
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
  await click("#env-toggle");
  await sleep(300);
  const covered = await run(`[...document.querySelectorAll('#pending .approval button')].filter((button) => {
    const r = button.getBoundingClientRect();
    return !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }).map((button) => button.textContent)`);
  assert.deepEqual(covered, []);
  assert.ok(await run("document.querySelectorAll('#pending .approval button').length >= 2"));
  await print("pedido-com-painel");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  // As conversas imitadas dão 404/409 nas consultas; o que não pode haver é erro de JavaScript.
  assert.deepEqual(browser.errors.filter((e) => !e.startsWith("Failed to load resource")), []);
});
