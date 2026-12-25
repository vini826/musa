// O programa (Electron): janela, segurança, ficar perto do relógio e sair sem deixar processos soltos.
// Abre escondido (--oculto), com dados e porta próprios. Precisa de `npm ci` em programa/.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { menuFor } from "../programa/menu.mjs";
import { control, tempFolder } from "./apoio.mjs";

const PROGRAM = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "programa");
// MUSE_WEB_PROGRAMA testa o .exe já montado.
const READY = process.env.MUSE_WEB_PROGRAMA;
const EXE = READY || path.join(PROGRAM, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const skip = existsSync(EXE) ? false : "o Electron não está baixado (npm ci em programa/)";
const PORT = 4491;
const URL_ = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let data;
let project;
let child;
let exited;
let page;

function launch(...args) {
  const env = { ...process.env, PORT: String(PORT), MUSE_WEB_DATA: data.folder, MUSE_WEB_PROVIDER: "echo" };
  delete env.ELECTRON_RUN_AS_NODE;
  return spawn(EXE, [...(READY ? [] : [PROGRAM]), ...args], { env, stdio: "ignore" });
}
const serverUp = () => fetch(`${URL_}/`, { method: "HEAD", signal: AbortSignal.timeout(1000) }).then(() => true, () => false);

before(async () => {
  if (skip) return;
  data = await tempFolder("programa");
  project = await tempFolder("projeto-programa");
  child = launch("--oculto", "--remote-debugging-port=0");
  exited = new Promise((resolve) => child.once("exit", resolve));
  const file = path.join(data.folder, "programa-dados", "DevToolsActivePort");
  let port;
  for (let i = 0; !port && i < 200; i += 1) {
    await sleep(100);
    port = await readFile(file, "utf8").then((t) => t.split("\n")[0], () => undefined);
  }
  for (let i = 0; !(await serverUp()) && i < 100; i += 1) await sleep(200);
  page = await control(port);
  await page.waitFor(`location.origin === "${URL_}" && document.querySelector("#mode")?.textContent`, 20_000);
});

after(async () => {
  page?.disconnect();
  if (child && child.exitCode === null) {
    launch("--sair");
    await Promise.race([exited, sleep(10_000)]);
    child.kill();
  }
  await data?.remove();
  await project?.remove();
});

test("menu do botão direito: caixa de texto, seleção, link e nada", () => {
  const editFlags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
  const labels = (params) => menuFor({ editFlags, ...params }, {}).filter((i) => i.type !== "separator").map((i) => i.label);
  assert.deepEqual(labels({}), []);
  assert.deepEqual(labels({ selectionText: "oi" }), ["Copiar"]);
  assert.deepEqual(labels({ isEditable: true }), ["Desfazer", "Refazer", "Recortar", "Copiar", "Colar", "Selecionar tudo"]);
  assert.equal(labels({ isEditable: true, misspelledWord: "projto", dictionarySuggestions: ["projeto"] })[0], "projeto");
  assert.deepEqual(labels({ linkURL: "https://exemplo.com" }), ["Abrir no navegador", "Copiar endereço"]);
  assert.deepEqual(labels({ linkURL: "file:///C:/Windows" }), []);
});

test("a página abre sem acesso ao computador e sem erros", { skip }, async () => {
  assert.equal(await page.evaluate("typeof require + typeof process"), "undefinedundefined");
  assert.deepEqual(page.errors, []);
});

test("microfone, copiar e avisos liberados só para a tela do Muse Web", { skip }, async () => {
  const states = await page.evaluate(`Promise.all(["microphone", "notifications", "camera", "geolocation"].map(async (name) => (await navigator.permissions.query({ name })).state))`);
  assert.equal(states[0], "granted");
  assert.equal(states[1], "granted");
  assert.notEqual(states[3], "granted");
  assert.equal(await page.evaluate("navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'abriu', () => 'recusou')"), "recusou");
});

test("a janela não sai do Muse Web", { skip }, async () => {
  await page.evaluate("location.href = 'file:///C:/Windows/win.ini'").catch(() => {});
  await sleep(500);
  assert.equal(await page.evaluate("location.origin"), URL_);
  assert.equal(await page.evaluate("window.open('file:///C:/Windows') === null"), true);
});

test("botão direito no projeto e nos arquivos abre o menu do Muse Web", { skip }, async () => {
  await mkdir(path.join(project.folder, "pasta"));
  await page.evaluate(`fetch("/api/projects/add", { method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ path: project.folder }))} })`);
  await page.evaluate('localStorage.setItem("muse-web:groupBy", "pasta")'); // o padrão é a lista de Recentes
  await page.send("Page.reload");
  const name = path.basename(project.folder);
  await page.waitFor(`[...document.querySelectorAll(".project-name")].some((b) => b.textContent.includes(${JSON.stringify(name)}))`);
  const rightClick = (find) => page.evaluate(`(() => {
    const node = ${find};
    const r = node.getBoundingClientRect();
    node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.x + 20, clientY: r.y + 5 }));
    const box = document.querySelector(".menu");
    return { texts: [...box.querySelectorAll(".menu-text")].map((t) => t.firstChild.textContent), left: box.getBoundingClientRect().left - r.x };
  })()`);
  const onProject = await rightClick(`[...document.querySelectorAll(".project-name")].find((b) => b.textContent.includes(${JSON.stringify(name)}))`);
  assert.deepEqual(onProject.texts, ["Nova conversa", "Copiar caminho da pasta", "Tirar da lista"]);
  assert.equal(Math.round(onProject.left), 20);

  await page.evaluate(`[...document.querySelectorAll(".menu-item")][0].click()`);
  await page.evaluate(`document.querySelector('#header-extra [title="Arquivos"]').click()`);
  await page.waitFor(`document.querySelector('.arq-row[data-path="pasta"]')`);
  const onFile = await rightClick(`document.querySelector('.arq-row[data-path="pasta"]')`);
  assert.deepEqual(onFile.texts, ["Abrir pasta", "Citar na mensagem", "Copiar caminho", "Copiar caminho no projeto"]);
  await page.press("Escape");
});

test("fechar a janela deixa o programa e o servidor ligados", { skip: skip || (process.platform !== "win32" && "só no Windows") }, async () => {
  spawn("taskkill", ["/PID", String(child.pid)], { stdio: "ignore" }); // sem /F: é o mesmo pedido do X da janela
  await sleep(1000);
  assert.equal(child.exitCode, null);
  assert.equal(await serverUp(), true);
  assert.equal(await page.evaluate("location.origin"), URL_);
});

test("sair encerra o programa e o servidor", { skip }, async () => {
  launch("--sair");
  const result = await Promise.race([exited, sleep(15_000).then(() => "demorou")]);
  assert.notEqual(result, "demorou");
  assert.equal(await serverUp(), false);
});
