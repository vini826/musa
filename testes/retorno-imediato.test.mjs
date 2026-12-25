// Nada de tela parada: a mensagem e o "trabalhando" aparecem no clique, antes de o Muse responder.
// O pedido ao servidor é segurado na própria página, para dar tempo de olhar a espera.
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

async function print(name) {
  if (!PRINTS) return;
  await mkdir(PRINTS, { recursive: true });
  await sleep(350);
  await browser.screenshot(path.join(PRINTS, `retorno-${name}.png`));
}

/** Segura os pedidos a esta rota até `release()`. Com `fail`, o envio dá errado. */
const hold = (route) => run(`(() => {
  window.__real ??= window.fetch.bind(window);
  window.__gate = new Promise((resolve) => { window.__release = resolve; });
  window.fetch = async (url, options) => {
    if (!String(url).includes(${JSON.stringify(route)})) return window.__real(url, options);
    if (await window.__gate) return new Response(JSON.stringify({ error: "Falhou de propósito." }), { status: 500 });
    return window.__real(url, options);
  };
})()`);
const release = (fail = false) => run(`window.__release(${fail})`);

const screen = () => run(`({
  box: document.querySelector("#input").value,
  bubbles: [...document.querySelectorAll("#scroll .msg.mine .user-text")].map((n) => n.textContent),
  activity: document.querySelector("#tail .activity #activity-label")?.textContent ?? null,
  sendBusy: document.querySelector("#send").classList.contains("busy"),
  progress: !document.querySelector("#progress").hidden,
  empty: Boolean(document.querySelector("#transcript > .empty")),
  title: document.querySelector("#title").textContent,
  banner: document.querySelector("#banner").textContent,
})`);

const idle = () => browser.waitFor("!document.querySelector('#tail .activity') && !document.querySelector('#tail .msg') && !document.querySelector('#send').classList.contains('busy') && document.querySelector('#progress').hidden", 30_000);

async function write(text) {
  await run("document.querySelector('#input').focus()");
  await browser.type(text);
  await browser.press("Enter");
}

before(async () => {
  app = await startApp({ port: 4601 });
  project = await tempFolder("projeto");
  await app.api("projects/add", { path: project.folder });
  browser = await openBrowser(app.url);
  await browser.waitFor("document.querySelector('#projects .project') && document.querySelector('#mode').textContent");
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await project?.remove();
});

test("conversa nova: a mensagem e o andamento aparecem antes de o Muse responder", async () => {
  await hold("/api/session/start");
  await write("primeira mensagem");
  await sleep(600);
  const waiting = await screen();
  await print("conversa-nova");
  assert.deepEqual(waiting.bubbles, ["primeira mensagem"]);
  assert.equal(waiting.box, "");
  assert.equal(waiting.activity, "Abrindo o Muse");
  assert.equal(waiting.empty, false, "a tela inicial sai na hora");
  assert.equal(waiting.title, "primeira mensagem");
  assert.ok(waiting.sendBusy && waiting.progress, JSON.stringify(waiting));

  await release();
  await browser.waitFor("document.querySelector('#transcript').textContent.includes('echo: primeira mensagem')", 30_000);
  await idle();
  assert.deepEqual((await screen()).bubbles, ["primeira mensagem"], "a cópia sai quando a de verdade chega");
});

test("conversa aberta: aparece na hora e some a cópia quando o Muse confirma", async () => {
  await hold("/api/session/send");
  await write("segunda mensagem");
  await sleep(100);
  const waiting = await screen();
  assert.deepEqual(waiting.bubbles, ["primeira mensagem", "segunda mensagem"]);
  assert.equal(waiting.activity, "Enviando");
  assert.equal(waiting.box, "");
  await print("conversa-aberta");

  await release();
  await browser.waitFor("document.querySelector('#transcript').textContent.includes('echo: segunda mensagem')", 30_000);
  await idle();
  assert.deepEqual((await screen()).bubbles, ["primeira mensagem", "segunda mensagem"]);
});

test("se o envio falha, o texto volta para a caixa e nada fica girando", async () => {
  await hold("/api/session/send");
  await write("vai falhar");
  await sleep(100);
  await release(true);
  await browser.waitFor("document.querySelector('#banner').textContent.includes('Falhou de propósito.')");
  const failed = await screen();
  assert.equal(failed.box, "vai falhar");
  assert.equal(failed.activity, null);
  assert.equal(failed.sendBusy, false);
  assert.equal(failed.bubbles.length, 2);
});

test("se a conversa nova não abre, a tela inicial volta com o texto na caixa", async () => {
  await run("document.querySelector('#input').value = ''; document.querySelector('#new').click()");
  await browser.waitFor("document.querySelector('#transcript > .empty')");
  await hold("/api/session/start");
  await write("sem sorte");
  await sleep(100);
  await release(true);
  await browser.waitFor("document.querySelector('#transcript > .empty')");
  const failed = await screen();
  assert.equal(failed.box, "sem sorte");
  assert.deepEqual(failed.bubbles, []);
  assert.equal(failed.activity, null);
});

test("a tela não acusa erros", () => {
  assert.deepEqual(browser.errors.filter((error) => !error.includes("500")), []);
});
