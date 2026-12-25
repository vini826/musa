// O básico continua de pé: a tela carrega sem erros e uma mensagem vai e volta (modo echo).
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

let app;
let browser;
let project;

before(async () => {
  app = await startApp({ port: 4391 });
  project = await tempFolder("projeto");
  await app.api("projects/add", { path: project.folder });
  browser = await openBrowser(app.url);
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await project?.remove();
});

test("a tela carrega sem erros", async () => {
  await browser.waitFor("document.querySelector('#mode').textContent.includes('Perguntar antes')");
  assert.deepEqual(browser.errors, []);
});

test("envia uma mensagem na pasta de teste e recebe a resposta", async () => {
  await browser.waitFor("document.querySelector('#folder').textContent.length > 0 && document.querySelector('#projects .project')");
  await browser.evaluate("document.querySelector('#folder').click()");
  await browser.evaluate(`[...document.querySelectorAll(".menu-item")].find(b => b.textContent.includes(${JSON.stringify(path.basename(project.folder))})).click()`);
  await browser.evaluate("document.querySelector('#input').focus()");
  await browser.type("ola teste");
  await browser.press("Enter");
  await browser.waitFor("document.querySelector('#transcript').textContent.includes('echo: ola teste')", 30_000);
  assert.deepEqual(browser.errors, []);
});

test("numa página, o pedido de aprovação continua na tela", async () => {
  const shown = (selector) => browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).getClientRects().length > 0`);
  const rules = await browser.evaluate("document.querySelector('#empty-rules').textContent");
  assert.ok(rules.length > 0);
  for (const start of ["conversa em andamento", "conversa nova"]) {
    if (start === "conversa nova") {
      await browser.click("#new");
      await browser.waitFor("document.querySelector('#transcript > .empty')");
    }
    await browser.click('#nav-extra [data-page="rotinas"]');
    await browser.waitFor("document.body.classList.contains('page-open')");
    // Um pedido que chega enquanto a pessoa está na página.
    await browser.evaluate("document.querySelector('#pending').innerHTML = '<div class=\"approval\">Aprovar comando?</div>'");
    assert.equal(await shown("#pending .approval"), true, start);
    for (const hidden of ["#composer", ".below", "#empty-rules", "#transcript"]) assert.equal(await shown(hidden), false, `${start}: ${hidden}`);
    await browser.evaluate("document.querySelector('#pending').replaceChildren()");
    assert.equal(await shown("#dock"), false, start);
    await browser.press("Escape");
    await browser.waitFor("!document.body.classList.contains('page-open')");
    assert.equal(await shown("#composer"), true, start);
  }
  assert.deepEqual(browser.errors, []);
});

test("pedido de outro site é recusado", async () => {
  const response = await fetch(`${app.url}/api/overview`, { headers: { cookie: app.cookie, origin: "http://outro.exemplo" } });
  assert.equal(response.status, 403);
});
