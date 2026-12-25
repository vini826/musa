// Páginas Projetos e Biblioteca: o que aparece, o que nunca pode ser lido ou gravado, e a tela.
// MUSE_WEB_PRINTS=<pasta> guarda prints das telas.
import assert from "node:assert/strict";
import { link, mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACLTAwEbEDQ0AAAAAElFTkSuQmCC", "base64");
const HTML = "<!doctype html>\n<h1>Cardápio</h1>\n<script>top.__invadiu = true; fetch('/api/overview')</script>\n";
const SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'><script>top.__invadiu = true</script><rect width='120' height='80' rx='12' fill='#3a8f7d'/><circle cx='60' cy='40' r='22' fill='#f4e3b5'/></svg>";

let app;
let browser;
let sandbox;
let site; // projeto principal
let reports; // segundo projeto, dentro de um repositório Git de mentira
let outside; // fora de qualquer projeto
let home;

const write = async (file, content) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
};
const q = (project, file) => new URLSearchParams({ project, ...(file !== undefined && { file }) }).toString();
const rejected = (promise, status) => assert.rejects(promise, (error) => {
  assert.ok(status ? error.status === status : error.status >= 400 && error.status < 500, `status ${error.status}: ${error.message}`);
  return true;
});

before(async () => {
  sandbox = await tempFolder("bib");
  // Os testes que chamam o recurso direto não podem ler a lista de projetos de quem usa o programa.
  process.env.MUSE_WEB_DATA = path.join(sandbox.folder, "dados");
  home = await tempFolder("casa");
  const root = await realpath(sandbox.folder);
  site = path.join(root, "site-da-padaria");
  reports = path.join(root, "relatorios-do-mes");
  outside = path.join(root, "fora");

  await write(path.join(site, "proposta.md"), "# Proposta\n\nTexto **importante**.\n\n- pão\n- café\n\n<img src=x onerror=top.__invadiu=true>\n");
  await write(path.join(site, "paginas", "cardapio.html"), HTML);
  await write(path.join(site, "imagens", "logo.svg"), SVG);
  await write(path.join(site, "imagens", "foto.png"), PNG);
  await write(path.join(site, "precos.csv"), 'produto;preço;obs\n"Pão; francês";0,90;"com ""casca"""\nCafé;5,00;\n');
  await write(path.join(site, "orcamento.xlsx"), "PK");
  await write(path.join(site, "codigo.js"), "process.exit(1)");
  await write(path.join(site, ".env"), "SEGREDO=1");
  await write(path.join(site, ".oculto", "nota.md"), "oculto");
  await write(path.join(site, "node_modules", "pacote", "leia.md"), "pacote");
  await write(path.join(site, "CLAUDE.md"), "Regra antiga\r\nSegunda linha\r\n");

  await write(path.join(reports, "resumo-de-dezembro.md"), "# Dezembro");
  await write(path.join(reports, "apresentacao.pptx"), "PK");
  await write(path.join(reports, ".git", "HEAD"), "ref: refs/heads/fechamento\n");

  await write(path.join(outside, "segredo.md"), "não pode aparecer");
  await symlink(outside, path.join(site, "atalho"), "junction");

  app = await startApp({ port: 4442, env: { USERPROFILE: home.folder, HOME: home.folder } });
  await app.api("projects/add", { path: reports });
  await app.api("projects/add", { path: site });
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await sandbox?.remove();
  await home?.remove();
});

test("projetos: um por pasta, com branch e instruções", async () => {
  const { projects } = await app.api("biblioteca/projetos");
  const byName = Object.fromEntries(projects.map((p) => [p.name, p]));
  assert.deepEqual(Object.keys(byName).sort(), ["relatorios-do-mes", "site-da-padaria"]);
  assert.deepEqual(byName["site-da-padaria"].instructions, ["CLAUDE.md"]);
  assert.equal(byName["relatorios-do-mes"].branch, "fechamento");
  assert.equal(byName["relatorios-do-mes"].conversations, 0);
});

// O modo echo não grava conversa, então a contagem é conferida com uma lista de mentira.
test("projetos: conta as conversas de cada pasta e a última atividade", async () => {
  const { default: feature } = await import("../recursos/biblioteca.mjs");
  const sessions = [
    { workspaceRoot: site, at: "2026-12-01T10:00:00.000Z" },
    { workspaceRoot: site, at: "2026-12-20T10:00:00.000Z" },
    { workspaceRoot: reports, at: "2026-12-10T10:00:00.000Z" },
  ];
  const { routes } = feature({ UserError: Error, hub: { listSessions: async () => sessions } });
  const { projects } = await routes["GET /api/biblioteca/projetos"]();
  assert.deepEqual(projects.map((p) => [p.name, p.conversations, p.lastAt]), [
    ["site-da-padaria", 2, "2026-12-20T10:00:00.000Z"],
    ["relatorios-do-mes", 1, "2026-12-10T10:00:00.000Z"],
  ]);
});

test("biblioteca: só o que vale reabrir, sem ocultos, pacotes, código ou atalhos", async () => {
  const { files } = await app.api("biblioteca/arquivos");
  const listed = files.map((f) => `${f.projectName}/${f.file}:${f.type}`).sort();
  assert.deepEqual(listed, [
    "relatorios-do-mes/apresentacao.pptx:apresentacao",
    "relatorios-do-mes/resumo-de-dezembro.md:documento",
    "site-da-padaria/imagens/foto.png:imagem",
    "site-da-padaria/imagens/logo.svg:imagem",
    "site-da-padaria/orcamento.xlsx:planilha",
    "site-da-padaria/paginas/cardapio.html:pagina",
    "site-da-padaria/precos.csv:planilha",
    "site-da-padaria/proposta.md:documento",
  ]);
});

test("pasta ampla (a do usuário) só mostra os arquivos soltos; projeto de dentro não duplica", async () => {
  const wide = await realpath(home.folder);
  await write(path.join(wide, "solto.txt"), "a");
  await write(path.join(wide, "Documentos", "pessoal.txt"), "b");
  await app.api("projects/add", { path: wide });
  await app.api("projects/add", { path: path.join(site, "paginas") });
  try {
    const { files, notes } = await app.api("biblioteca/arquivos");
    assert.deepEqual(files.filter((f) => f.project === wide).map((f) => f.file), ["solto.txt"]);
    assert.equal(notes.length, 1);
    assert.deepEqual(files.filter((f) => f.name === "cardapio.html").map((f) => f.projectName), ["paginas"]);
  } finally {
    await app.api("projects/remove", { path: wide });
    await app.api("projects/remove", { path: path.join(site, "paginas") });
  }
});

test("nada de fora do projeto, oculto ou de outro tipo é lido", async () => {
  const attempts = ["../fora/segredo.md", "atalho/segredo.md", path.join(outside, "segredo.md"), ".env", ".oculto/nota.md",
    "codigo.js", "CLAUDE.md", "proposta.md:stream", "nao-existe.md", "imagens", ""];
  for (const file of attempts) {
    await rejected(app.api(`biblioteca/previa?${q(site, file)}`), 404);
    await rejected(app.api("biblioteca/abrir", { project: site, file, como: "programa" }), 404);
    const image = await fetch(`${app.url}/api/biblioteca/imagem?${q(site, file)}`, { headers: { cookie: app.cookie } });
    assert.equal(image.status, 404, file);
  }
  await rejected(app.api(`biblioteca/previa?${q(outside, "segredo.md")}`), 404);
  await rejected(app.api("biblioteca/instrucoes", { project: outside, name: "AGENTS.md", text: "x", version: null }), 404);
  await rejected(app.api("biblioteca/abrir", { project: outside, como: "pasta" }), 404);
});

test("imagem vem isolada; HTML só como texto", async () => {
  const image = await fetch(`${app.url}/api/biblioteca/imagem?${q(site, "imagens/logo.svg")}`, { headers: { cookie: app.cookie } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/svg+xml");
  assert.match(image.headers.get("content-security-policy"), /sandbox/);
  assert.equal(image.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(`${app.url}/api/biblioteca/imagem?${q(site, "imagens/logo.svg")}`)).status, 403);
  const html = await fetch(`${app.url}/api/biblioteca/imagem?${q(site, "paginas/cardapio.html")}`, { headers: { cookie: app.cookie } });
  assert.equal(html.status, 415);
  const preview = await app.api(`biblioteca/previa?${q(site, "paginas/cardapio.html")}`);
  assert.equal(preview.kind, "codigo");
  assert.equal(preview.text, HTML);
});

test("instruções: cria, confere versão, mantém o fim de linha e não escreve através de atalhos", async () => {
  const load = async (name) => (await app.api(`biblioteca/instrucoes?${q(site)}`)).files.find((f) => f.name === name);
  const claude = await load("CLAUDE.md");
  assert.equal(claude.text, "Regra antiga\nSegunda linha\n");
  await app.api("biblioteca/instrucoes", { project: site, name: "CLAUDE.md", text: "Regra nova\nOutra\n", version: claude.version });
  assert.equal(await readFile(path.join(site, "CLAUDE.md"), "utf8"), "Regra nova\r\nOutra\r\n");
  await rejected(app.api("biblioteca/instrucoes", { project: site, name: "CLAUDE.md", text: "velha", version: claude.version }), 409);

  for (const name of ["codigo.js", "../CLAUDE.md", "agents.md.bak"]) {
    await rejected(app.api("biblioteca/instrucoes", { project: site, name, text: "x", version: null }), 400);
  }

  // Um atalho (junção) no lugar do arquivo não é seguido.
  await symlink(outside, path.join(reports, "AGENTS.md"), "junction");
  await rejected(app.api("biblioteca/instrucoes", { project: reports, name: "AGENTS.md", text: "x", version: null }), 409);

  // Um arquivo ligado a outro de fora (hard link) é substituído, e o de fora fica como estava.
  await link(path.join(outside, "segredo.md"), path.join(reports, "CLAUDE.md"));
  const linked = (await app.api(`biblioteca/instrucoes?${q(reports)}`)).files.find((f) => f.name === "CLAUDE.md");
  await app.api("biblioteca/instrucoes", { project: reports, name: "CLAUDE.md", text: "do projeto", version: linked.version });
  assert.equal(await readFile(path.join(outside, "segredo.md"), "utf8"), "não pode aparecer");
  assert.equal(await readFile(path.join(reports, "CLAUDE.md"), "utf8"), "do projeto");
  assert.deepEqual((await readdir(reports)).filter((n) => n.endsWith(".tmp")), []);
});

test("abrir: só caminhos conferidos chegam ao sistema", async () => {
  const { default: feature } = await import("../recursos/biblioteca.mjs");
  const { UserError } = await import("../muse.mjs");
  const launched = [];
  const { routes } = feature({ UserError, rootFor: async () => site }, { launch: (how, target) => launched.push([how, target]) });
  const open = routes["POST /api/biblioteca/abrir"];
  await open({ project: site, como: "pasta" });
  await open({ project: site, file: "proposta.md", como: "pasta" });
  await open({ project: site, file: "paginas/cardapio.html", como: "programa" });
  await assert.rejects(open({ project: site, file: "codigo.js", como: "programa" }), UserError);
  await assert.rejects(open({ project: site, file: "atalho/segredo.md", como: "pasta" }), UserError);
  await assert.rejects(open({ project: site, file: "proposta.md", como: "rodar" }), UserError);
  assert.deepEqual(launched, [
    ["abrir", site],
    ["mostrar", path.join(site, "proposta.md")],
    ["abrir", path.join(site, "paginas", "cardapio.html")],
  ]);
});

const prints = process.env.MUSE_WEB_PRINTS;
const shot = async (name) => {
  if (!prints) return;
  await mkdir(prints, { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await browser.screenshot(path.join(prints, `${name}.png`));
};
const dark = (value) => browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const clickText = (selector, text) => browser.evaluate(
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})).click()`);

test("tela: projetos, editor de instruções", async () => {
  browser = await openBrowser(app.url);
  await dark("dark");
  await browser.waitFor("[...document.querySelectorAll('#nav-extra .nav')].some((b) => b.textContent === 'Biblioteca')");
  await clickText("#nav-extra .nav", "Projetos");
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 2");
  await shot("biblioteca-projetos");

  await browser.evaluate(`(() => { const f = document.querySelector('.bib-search'); f.value = 'padaria'; f.dispatchEvent(new Event('input')); })()`);
  assert.equal(await browser.evaluate("document.querySelectorAll('.bib-card').length"), 1);

  await clickText(".bib-card button", "Instruções");
  await browser.waitFor("document.querySelector('.bib-editor textarea:not(:disabled)')");
  // Só há CLAUDE.md: abre nele.
  assert.equal(await browser.evaluate("document.querySelector('.bib-tabs [aria-selected=true]').textContent"), "CLAUDE.md");
  await clickText(".bib-tabs button", "AGENTS.md");
  assert.match(await browser.evaluate("document.querySelector('.bib-note').textContent"), /ignorar o CLAUDE\.md/);
  await browser.evaluate("document.querySelector('.bib-editor textarea').focus()");
  await browser.type("Responda em português.");
  await browser.press("Escape");
  await browser.waitFor("!document.querySelector('.bib-confirm').hidden");
  assert.ok(await browser.evaluate("document.querySelector('.bib-editor').open"), "Esc não pode perder o texto");
  await shot("biblioteca-instrucoes");
  await clickText(".bib-confirm button", "Continuar");
  await browser.press("s", { ctrl: true, code: "KeyS" });
  await browser.waitFor("document.querySelector('.bib-message').textContent.includes('salvo')");
  assert.equal(await readFile(path.join(site, "AGENTS.md"), "utf8"), "Responda em português.");
  await browser.press("Escape");
  await browser.waitFor("!document.querySelector('.bib-editor')");
  await browser.waitFor("document.querySelector('.bib-card').textContent.includes('AGENTS.md e CLAUDE.md')");
  assert.deepEqual(browser.errors, []);
});

test("tela: biblioteca, filtros e prévias", async () => {
  await clickText("#nav-extra .nav", "Biblioteca");
  await browser.waitFor("document.querySelectorAll('.bib-tile').length === 8");
  await browser.waitFor("[...document.querySelectorAll('.bib-thumb img')].every((i) => i.complete && i.naturalWidth > 0)");
  await shot("biblioteca-arquivos");

  await clickText(".bib-chips button", "Planilhas");
  assert.equal(await browser.evaluate("document.querySelectorAll('.bib-tile').length"), 2);
  await clickText(".bib-tile", "precos.csv");
  await browser.waitFor("document.querySelector('.bib-preview table')");
  assert.equal(await browser.evaluate("document.querySelector('.bib-preview td').textContent"), "Pão; francês");
  await browser.press("Escape");
  await browser.waitFor("!document.querySelector('.bib-preview')");

  await clickText(".bib-chips button", "Tudo");
  await clickText(".bib-tile", "cardapio.html");
  await browser.waitFor("document.querySelector('.bib-preview pre')");
  assert.match(await browser.evaluate("document.querySelector('.bib-preview pre').textContent"), /<script>/);
  await shot("biblioteca-previa-html");
  await browser.press("Escape");

  await clickText(".bib-tile", "proposta.md");
  await browser.waitFor("document.querySelector('.bib-preview .agent h2')");
  assert.equal(await browser.evaluate("document.querySelectorAll('.bib-preview .agent img').length"), 0);
  await shot("biblioteca-previa-texto");
  await browser.press("Escape");

  await clickText(".bib-tile", "logo.svg");
  await browser.waitFor("document.querySelector('.bib-preview .bib-image')?.naturalWidth > 0");
  await shot("biblioteca-previa-imagem");
  await browser.press("Escape");
  assert.equal(await browser.evaluate("window.__invadiu === undefined"), true);

  await browser.evaluate(`(() => { const s = document.querySelector('.bib select'); s.value = [...s.options].find((o) => o.textContent === 'relatorios-do-mes').value; s.dispatchEvent(new Event('change')); })()`);
  assert.equal(await browser.evaluate("document.querySelectorAll('.bib-tile').length"), 2);
  assert.deepEqual(browser.errors, []);
});

test("tela: adicionar pasta volta para a lista; ver arquivos, tirar e nova conversa", async () => {
  const extra = path.join(path.dirname(site), "pasta-nova");
  await write(path.join(extra, "nota.txt"), "oi");
  await clickText("#nav-extra .nav", "Projetos");
  await browser.waitFor("document.querySelector('.bib-search')");
  await browser.evaluate(`(() => { const f = document.querySelector('.bib-search'); f.value = ''; f.dispatchEvent(new Event('input')); })()`);
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 2");
  await clickText(".bib-head button", "Adicionar pasta");
  await browser.waitFor("document.querySelector('#picker').open");
  await browser.evaluate(`(() => { document.querySelector('#picker-path').value = ${JSON.stringify(extra)}; document.querySelector('#picker-form').requestSubmit(); })()`);
  // Espera a lista da pasta digitada chegar: antes disso o botão ainda usa a anterior.
  await browser.waitFor(`document.querySelector('#picker').textContent.includes('Não há pastas aqui dentro') && !document.querySelector('#picker-choose').disabled`);
  await browser.click("#picker-choose");
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 3 && !document.querySelector('#page').hidden");

  const more = (name) => browser.evaluate(`[...document.querySelectorAll('.bib-card')].find((c) => c.querySelector('h3').textContent === ${JSON.stringify(name)}).querySelector('[aria-haspopup=menu]').click()`);
  await more("pasta-nova");
  await clickText(".menu-item", "Ver arquivos");
  await browser.waitFor("document.querySelectorAll('.bib-tile').length === 1");
  assert.equal(await browser.evaluate("document.querySelector('.bib select').selectedOptions[0].textContent"), "pasta-nova");

  await clickText("#nav-extra .nav", "Projetos");
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 3");
  await more("pasta-nova");
  await clickText(".menu-item", "Tirar da lista");
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 2");
  assert.equal(await readFile(path.join(extra, "nota.txt"), "utf8"), "oi");

  await browser.evaluate(`[...document.querySelectorAll('.bib-card')].find((c) => c.querySelector('h3').textContent === 'site-da-padaria').querySelector('.button.primary').click()`);
  await browser.waitFor("document.querySelector('#page').hidden && document.querySelector('#folder').textContent === 'site-da-padaria'");
  assert.deepEqual(browser.errors, []);
});

test("tela: tema claro e janela estreita", async () => {
  await dark("light");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 420, height: 800, deviceScaleFactor: 1, mobile: false });
  await clickText("#nav-extra .nav", "Projetos");
  await browser.waitFor("document.querySelectorAll('.bib-card').length === 2");
  assert.equal(await browser.evaluate("document.querySelector('#page').scrollWidth <= document.querySelector('#page').clientWidth"), true);
  await shot("biblioteca-estreita");
  assert.deepEqual(browser.errors, []);
});
