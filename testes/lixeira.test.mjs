// Apagar conversa: vai para a lixeira, dá para restaurar e apagar de vez. As conversas do teste são
// gravadas pelo próprio `muse exec` (modo echo, sem gastar uso) numa pasta de dados à parte.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { findMuse } from "../muse.mjs";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

describe("apagar conversas", () => {
  let app;
  let browser;
  let history;
  let project;

  const rows = `[...document.querySelectorAll("#projects .session-row .session-title")].map((n) => n.textContent)`;
  const listed = async () => (await app.api("overview")).sessions;
  const byTitle = async (title) => (await listed()).find((s) => s.title === title).sessionId;
  const trashed = async () => (await app.api("lixeira")).conversas;
  const menuItem = (label) => `[...document.querySelectorAll(".menu-item")].find((b) => b.querySelector(".menu-text").textContent === ${JSON.stringify(label)})`;
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find((b) => b.textContent === ${JSON.stringify(label)})`;

  before(async () => {
    history = await tempFolder("lixeira-historico");
    project = await tempFolder("lixeira-projeto");
    for (const text of ["conversa-um", "conversa-dois", "conversa-tres"]) {
      execFileSync(findMuse(), ["exec", "--provider", "echo", text], {
        cwd: project.folder, env: { ...process.env, XDG_DATA_HOME: history.folder }, stdio: "ignore", timeout: 60_000,
      });
    }
    // O servidor em modo echo não lê conversas gravadas. Aqui é o Muse normal, sem mandar mensagem: não gasta uso.
    app = await startApp({ port: 4581, env: { XDG_DATA_HOME: history.folder, MUSE_WEB_PROVIDER: "" } });
    await app.api("projects/add", { path: project.folder });
    browser = await openBrowser(`${app.url}/`);
    await browser.waitFor(`${rows}.length === 3`);
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await history.remove();
    await project.remove();
  });

  test("recusa o que não é uma conversa", async () => {
    for (const sessionId of ["..", "../../x", "", undefined]) {
      await assert.rejects(app.api("lixeira/apagar", { sessionId }), { status: 400 });
      await assert.rejects(app.api("lixeira/restaurar", { sessionId }), { status: 400 });
      await assert.rejects(app.api("lixeira/apagar-de-vez", { sessionId }), { status: 400 });
    }
    await assert.rejects(app.api("lixeira/apagar", { sessionId: "00000000-0000-0000-0000-000000000000" }), { status: 404 });
    assert.equal((await listed()).length, 3);
  });

  test("apagar tira da lista, restaurar traz de volta", async () => {
    const id = await byTitle("conversa-um");
    await app.api("prefs", { sessionId: id, pinned: true });
    await app.api("lixeira/apagar", { sessionId: id });
    assert.deepEqual((await listed()).map((s) => s.title).sort(), ["conversa-dois", "conversa-tres"]);
    assert.deepEqual((await trashed()).map((c) => c.title), ["conversa-um"]);
    assert.ok(!(await app.api("overview")).pinned.includes(id));

    await app.api("lixeira/restaurar", { sessionId: id });
    assert.equal((await listed()).length, 3);
    assert.deepEqual(await trashed(), []);
  });

  test("conversa aberta é fechada antes de sair", async () => {
    const id = await byTitle("conversa-dois");
    await app.api("session/open", { sessionId: id });
    await app.api("lixeira/apagar", { sessionId: id });
    assert.ok(!(await listed()).some((s) => s.sessionId === id));
    await assert.rejects(app.api("session/open", { sessionId: id }));
    await app.api("lixeira/restaurar", { sessionId: id });
    assert.equal((await app.api("session/open", { sessionId: id })).sessionId, id);
  });

  test("pela tela: Apagar pede confirmação, e a conversa volta pelas Configurações", async () => {
    await browser.goto(`${app.url}/`);
    await browser.waitFor(`${rows}.length === 3`);
    const open = `[...document.querySelectorAll("#projects .session-row")].find((r) => r.textContent.includes("conversa-tres")).querySelector(".row-more").click()`;

    await browser.evaluate(open);
    await browser.evaluate(`${menuItem("Apagar")}.click()`);
    await browser.waitFor(`Boolean(document.querySelector("dialog.confirm-delete[open]"))`);
    await browser.press("Escape"); // desistir não apaga
    await browser.waitFor(`!document.querySelector("dialog.confirm-delete")`);
    assert.equal((await listed()).length, 3);

    await browser.evaluate(open);
    await browser.evaluate(`${menuItem("Apagar")}.click()`);
    await browser.evaluate(`${button("dialog.confirm-delete", "Apagar")}.click()`);
    await browser.waitFor(`${rows}.length === 2`);

    await browser.press(",", { ctrl: true, code: "Comma" });
    await browser.evaluate(`document.querySelector('.settings-tab[data-section="apagadas"]').click()`);
    await browser.waitFor(`document.querySelector(".trash-list")?.textContent.includes("conversa-tres")`);
    assert.ok(!(await browser.evaluate(`document.querySelector(".trash").textContent`)).includes("false"));
    await browser.evaluate(`${button(".trash-list", "Restaurar")}.click()`);
    await browser.waitFor(`document.querySelector(".trash")?.textContent.includes("Nada aqui")`);
    await browser.waitFor(`${rows}.length === 3`);
    assert.deepEqual(browser.errors, []);
  });

  test("apagar de vez não tem volta", async () => {
    const id = await byTitle("conversa-um");
    await app.api("lixeira/apagar", { sessionId: id });
    await app.api("lixeira/apagar-de-vez", { sessionId: id });
    assert.deepEqual(await trashed(), []);
    assert.deepEqual(await readdir(path.join(app.data, "lixeira")), []);
    await assert.rejects(app.api("lixeira/restaurar", { sessionId: id }), { status: 404 });
    assert.equal((await listed()).length, 2);
  });
});
