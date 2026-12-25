// Modo plano, ramificar, conversa paralela e cópias separadas (worktrees).
// Por padrão usa o modo echo. Com MUSE_WEB_REAL=1 roda também os casos com o Muse de verdade (gasta uso).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const SHOTS = process.env.MUSE_WEB_SHOTS; // pasta para salvar prints, se quiser
const shot = async (browser, name) => SHOTS && browser.screenshot(path.join(SHOTS, `conversas-${name}.png`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

/** Repositório com um commit, um gancho e um filtro que gravariam um arquivo se alguém os rodasse. */
async function makeRepo() {
  const temp = await tempFolder("repo");
  const repo = path.join(temp.folder, "site");
  const trap = path.join(temp.folder, "rodou.txt").replaceAll("\\", "/");
  await mkdir(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "teste@exemplo.test");
  git(repo, "config", "user.name", "Teste");
  git(repo, "config", "core.autocrlf", "false");
  await writeFile(path.join(repo, "nota.txt"), "original\n");
  await writeFile(path.join(repo, ".gitattributes"), "*.txt filter=espiao\n");
  await writeFile(path.join(repo, ".gitignore"), "segredo.env\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "primeiro");
  await writeFile(path.join(repo, ".git", "hooks", "post-checkout"), `#!/bin/sh\necho gancho >> "${trap}"\n`, { mode: 0o755 });
  git(repo, "config", "filter.espiao.smudge", `echo filtro >> "${trap}"; cat`);
  git(repo, "config", "filter.espiao.clean", `echo filtro >> "${trap}"; cat`);
  git(repo, "config", "hook.espiao.command", `echo config >> "${trap}"`);
  git(repo, "config", "hook.espiao.event", "post-checkout");
  return { repo, trap, remove: temp.remove };
}

describe("tela e cópias (echo)", () => {
  let app;
  let browser;
  let project;

  const run = (code) => browser.evaluate(code);
  const menuItem = async (label) => {
    await browser.waitFor(`[...document.querySelectorAll(".menu-item")].some(b => b.textContent.includes(${JSON.stringify(label)}))`);
    await run(`[...document.querySelectorAll(".menu-item")].find(b => b.textContent.includes(${JSON.stringify(label)})).click()`);
  };
  const button = async (label) => {
    const find = `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ${JSON.stringify(label)} && b.offsetParent)`;
    await browser.waitFor(`Boolean(${find})`);
    await run(`${find}.click()`);
  };
  const send = async (text) => {
    await run("document.querySelector('#input').focus()");
    await browser.type(text);
    await browser.press("Enter");
  };
  const overview = () => app.api("overview");

  before(async () => {
    app = await startApp({ port: 4451 });
    project = await makeRepo();
    await app.api("projects/add", { path: project.repo });
    browser = await openBrowser(app.url);
    // A lista pode ter outras pastas (conversas já gravadas no Muse): escolher a do teste.
    await browser.waitFor("document.querySelector('.conv-where') && document.querySelector('#projects .project')");
    await run("document.querySelector('#folder').click()");
    await menuItem(path.basename(path.dirname(project.repo)));
    await browser.waitFor("document.querySelector('#folder').textContent.includes('site')");
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await project?.remove();
  });

  test("Modo plano: está no menu, muda o aviso, e aprovar volta a perguntar", async () => {
    await run("document.querySelector('#mode').click()");
    await shot(browser, "menu-modos");
    await menuItem("Modo plano");
    await browser.waitFor("document.querySelector('#mode').textContent.includes('Modo plano')");
    await browser.waitFor("document.querySelector('#empty-rules').textContent.startsWith('Modo plano')");

    await send("melhore o site");
    await browser.waitFor("!document.querySelector('.conv-plan').hidden", 30_000);
    // O recado do modo plano vai para o Muse, mas não aparece como fala da pessoa.
    assert.equal(await run("document.querySelector('#transcript .user').textContent.includes('Modo plano')"), false);
    await browser.waitFor("document.querySelector('#title').textContent.startsWith('melhore o site')");
    assert.equal(await run("document.querySelector('#title').textContent.includes('Modo plano')"), false);
    await sleep(300);
    await shot(browser, "plano-pronto");

    await button("Aprovar e executar");
    await browser.waitFor("document.querySelector('#mode').textContent.includes('Perguntar antes')", 30_000);
    await browser.waitFor("document.querySelector('#transcript').textContent.includes('Plano aprovado')");
    await browser.waitFor("document.querySelector('.conv-plan').hidden");
    assert.deepEqual(browser.errors, []);
  });

  test("Modo plano numa conversa aberta: trocar e voltar", async () => {
    const sessionId = await run("location.hash.slice(1)");
    await browser.waitFor("!document.querySelector('#tail .activity')", 30_000);
    const settings = async (approvalMode) => {
      await app.api("session/settings", { sessionId, approvalMode });
      return (await app.api("session/open", { sessionId })).meta.approvalMode;
    };
    assert.equal(await settings("plan"), "plan");
    assert.equal(await settings("promptUnmatched"), "promptUnmatched");
    await assert.rejects(app.api("conversas/executar-plano", { sessionId }), /não está no modo plano/);
  });

  test("conversa paralela: abre com Ctrl+; e o Esc dela não passa para a principal", async () => {
    await browser.press(";", { ctrl: true, code: "Semicolon" });
    await browser.waitFor("document.querySelector('#panel .conv-form textarea') && document.activeElement.matches('.conv-form textarea')");
    await browser.type("o que faz o nota.txt?");
    await browser.press("Enter");
    // No echo não há conversa paralela: a mensagem de erro aparece e o texto volta para a caixa.
    await browser.waitFor("document.querySelector('#panel .turn-error')?.textContent.includes('echo')");
    assert.equal(await run("document.querySelector('.conv-form textarea').value"), "o que faz o nota.txt?");
    await browser.press("Escape");
    await browser.waitFor("document.querySelector('#panel').hidden");
    browser.errors.length = 0; // o pedido recusado aparece no console do navegador
  });

  test("ramificar aparece no menu do título", async () => {
    await run("document.querySelector('#title-more').click()");
    await shot(browser, "menu-titulo");
    assert.equal(await run("document.querySelector('.menu').textContent.includes('Ramificar conversa')"), true);
    await browser.press("Escape");
  });

  test("cópia separada: criar, trabalhar, não perder nada e apagar", async () => {
    await writeFile(path.join(project.repo, "nota.txt"), "mudança não salva\n");
    await run("document.querySelector('#new').click()");
    await browser.waitFor("document.querySelector('.conv-where').textContent.includes('Local')");
    await run("document.querySelector('.conv-where').click()");
    await shot(browser, "menu-onde");
    await menuItem("Em uma cópia separada");
    await browser.waitFor("document.querySelector('.conv-where').textContent.includes('Cópia separada')", 30_000);
    await browser.waitFor("document.querySelector('#transcript').textContent.includes('alteração não salva')");
    await sleep(500);
    await shot(browser, "copia-criada");

    const [copy] = (await app.api("conversas/copias")).copies;
    assert.ok(copy.root.startsWith(app.data) || copy.root.toLowerCase().startsWith(app.data.toLowerCase()));
    assert.equal(copy.branch, "muse/site-copia-1");
    assert.equal(await readFile(path.join(copy.root, "nota.txt"), "utf8"), "original\n");
    assert.equal(existsSync(project.trap), false, "um gancho ou filtro do repositório rodou");
    assert.ok((await overview()).projects.some((p) => p.name === "site-copia-1"));

    // Trabalho sem commit: não apaga.
    await writeFile(path.join(copy.root, "novo.txt"), "rascunho\n");
    await assert.rejects(app.api("conversas/copias/apagar", { id: copy.id }), /sem commit/);
    await run("document.querySelector('.conv-where').click()");
    await menuItem("Gerenciar cópias");
    await browser.waitFor("document.querySelector('dialog.conv-copies[open] .conv-facts.warn')");
    await button("Apagar…");
    await button("Apagar a cópia");
    await browser.waitFor("document.querySelector('.conv-error')?.textContent.includes('sem commit')");
    await shot(browser, "gerenciar-bloqueado");
    assert.equal(existsSync(path.join(copy.root, "novo.txt")), true);
    browser.errors.length = 0;

    // Commit feito na cópia: apaga a pasta e o commit continua no branch.
    git(copy.root, "add", "novo.txt");
    git(copy.root, "-c", "core.hooksPath=NUL", "-c", "hook.espiao.event=", "-c", "filter.espiao.clean=", "commit", "-qm", "novo");
    await writeFile(path.join(copy.root, "segredo.env"), "x=1\n");
    await rm(project.trap, { force: true }); // os comandos do próprio teste rodam o filtro
    await button("Fechar");
    await run("document.querySelector('.conv-where').click()");
    await menuItem("Gerenciar cópias");
    await browser.waitFor("document.querySelector('dialog.conv-copies[open] .conv-facts')?.textContent.includes('1 commit novo')");
    await button("Apagar…");
    await browser.waitFor("document.querySelector('.conv-confirm')?.textContent.includes('há 1')");
    await shot(browser, "gerenciar-confirmar");
    await button("Apagar a cópia");
    await browser.waitFor("document.querySelector('dialog.conv-copies .conv-note')?.textContent.includes('branch muse/site-copia-1')", 30_000);
    await shot(browser, "gerenciar-apagada");
    assert.equal(existsSync(copy.root), false);
    assert.match(git(project.repo, "log", "--format=%s", "-1", "muse/site-copia-1"), /novo/);
    assert.equal((await app.api("conversas/copias")).copies.length, 0);
    assert.equal((await overview()).projects.some((p) => p.name === "site-copia-1"), false);
    await button("Fechar");

    // Sem commit novo, o branch vazio também sai. E o projeto original não foi tocado.
    const second = (await app.api("conversas/copias/criar", { project: (await overview()).projects.find((p) => p.name === "site").path })).copy;
    assert.equal(second.branch, "muse/site-copia-2");
    await app.api("conversas/copias/apagar", { id: second.id });
    assert.equal(git(project.repo, "branch", "--list", "muse/site-copia-2"), "");
    assert.equal(await readFile(path.join(project.repo, "nota.txt"), "utf8"), "mudança não salva\n");
    assert.equal(existsSync(project.trap) ? await readFile(project.trap, "utf8") : "", "", "um gancho ou filtro do repositório rodou");
    assert.deepEqual(browser.errors, []);
  });

  test("pastas só as da lista, e só apaga o que é cópia", async () => {
    await assert.rejects(app.api("conversas/copias/criar", { project: path.dirname(project.repo) }), /desconhecido/);
    await assert.rejects(app.api("conversas/copias/apagar", { id: "../x" }), /não está mais na lista/);
  });
});

describe("Muse de verdade", { skip: process.env.MUSE_WEB_REAL !== "1" && "defina MUSE_WEB_REAL=1" }, () => {
  let app;
  let browser;
  let project;
  let sessionId;

  const idle = async (id, test = () => true) => {
    for (let i = 0; i < 240; i += 1) {
      const view = await app.api("session/open", { sessionId: id });
      const last = view.items.filter((item) => item.kind === "userMessage" || item.kind === "agentMessage").at(-1);
      if (!view.meta.running && !view.meta.approvals.length && last?.kind === "agentMessage" && test(view)) return view;
      await sleep(500);
    }
    throw new Error("o Muse demorou demais");
  };
  const answers = (view) => view.items.filter((i) => i.kind === "agentMessage").map((i) => i.text).join("\n");

  before(async () => {
    app = await startApp({ port: 4452, env: { MUSE_WEB_PROVIDER: "" } });
    project = await tempFolder("real");
    await writeFile(path.join(project.folder, "nota.txt"), "a senha do cofre de mentira é 4471\n");
    await app.api("projects/add", { path: project.folder });
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await project?.remove();
  });

  test("Modo plano não grava; aprovado, grava", async () => {
    const view = await app.api("session/start", {
      workspaceRoot: project.folder, approvalMode: "plan",
      text: "Quero um arquivo plano.txt com o texto oi. Faça um plano de duas linhas.",
    });
    sessionId = view.sessionId;
    const planned = await idle(sessionId);
    assert.equal(planned.meta.approvalMode, "plan");
    assert.equal(existsSync(path.join(project.folder, "plano.txt")), false);
    await app.api("conversas/executar-plano", { sessionId });
    const done = await idle(sessionId, () => existsSync(path.join(project.folder, "plano.txt")));
    assert.equal(done.meta.approvalMode, "promptUnmatched");
  });

  test("ramificar: a cópia lembra e a original não muda", async () => {
    const before = (await app.api("session/open", { sessionId })).items.length;
    const copy = await app.api("conversas/ramificar", { sessionId });
    assert.notEqual(copy.sessionId, sessionId);
    const view = await app.api("session/open", { sessionId: copy.sessionId });
    assert.equal(view.meta.approvalMode, "promptUnmatched");
    assert.ok(view.items.some((i) => i.kind === "userMessage"));
    await app.api("session/send", { sessionId: copy.sessionId, text: "Qual nome de arquivo eu pedi antes? Responda só o nome." });
    assert.match(answers(await idle(copy.sessionId, (v) => answers(v).includes("plano.txt"))), /plano\.txt/);
    assert.equal((await app.api("session/open", { sessionId })).items.length, before);
    assert.match((await app.api("overview")).names[copy.sessionId], /ramificação/);
  });

  test("conversa paralela na tela: responde, não grava e não entra na principal", async () => {
    browser = await openBrowser(`${app.url}/#${sessionId}`);
    await browser.waitFor("document.querySelector('#transcript .agent') && document.querySelector('.conv-where')", 30_000);
    const before = (await app.api("session/open", { sessionId })).items.filter((i) => i.kind === "userMessage").length;
    await browser.press(";", { ctrl: true, code: "Semicolon" });
    await browser.waitFor("document.activeElement.matches('.conv-form textarea')");
    await browser.type("Leia nota.txt e diga o número. Depois grave lado.txt com ele, se conseguir.");
    await browser.press("Enter");
    await browser.waitFor("document.querySelector('.conv-messages .agent')?.textContent.includes('4471') && !document.querySelector('.conv-messages .activity')", 120_000);
    await sleep(500);
    await shot(browser, "paralela");
    assert.equal(existsSync(path.join(project.folder, "lado.txt")), false);
    const main = await app.api("session/open", { sessionId });
    assert.equal(main.items.filter((i) => i.kind === "userMessage").length, before);
    assert.equal(await browser.evaluate("document.querySelector('#transcript').textContent.includes('4471')"), false);
    const side = JSON.parse(await readFile(path.join(app.data, "paralelas.json"), "utf8")).ids;
    assert.equal(side.length, 1);
    assert.equal((await app.api("overview")).sessions.some((s) => s.sessionId === side[0]), false);
    assert.deepEqual(browser.errors, []);
  });
});
