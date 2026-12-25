// "Nenhuma pasta": conversar sem escolher projeto, cada conversa na própria pasta.
// Tudo fica em pastas de teste: nada é criado nos Documentos de verdade, o histórico do Muse é outro
// (XDG_DATA_HOME), para nenhuma conversa real aparecer, e o Explorador não é aberto.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const NAME = /^\d{4}-\d{2}-\d{2} \d{4}( \(\d+\))?$/;
const q = JSON.stringify;

describe("pastas das conversas (sem servidor)", () => {
  let data;
  let projects;
  let feature;
  const before_ = process.env.MUSE_WEB_DATA;

  before(async () => {
    data = await tempFolder("sem-pasta");
    process.env.MUSE_WEB_DATA = data.folder; // lido quando o módulo carrega
    projects = await import("../projects.mjs");
    ({ default: feature } = await import("../recursos/sem-pasta.mjs"));
  });

  after(async () => {
    if (before_ === undefined) delete process.env.MUSE_WEB_DATA;
    else process.env.MUSE_WEB_DATA = before_;
    await data?.remove();
  });

  test("o nome é a data e a hora, com número quando já existe", async () => {
    const when = new Date(2026, 11, 24, 1, 5);
    const made = [];
    for (let i = 0; i < 3; i += 1) made.push(await projects.createNoFolder(when));
    assert.deepEqual(made.map((p) => path.basename(p)), ["2026-12-24 0105", "2026-12-24 0105 (2)", "2026-12-24 0105 (3)"]);
    assert.equal(path.basename(path.dirname(made[0])), "Musa");
    assert.ok(made.every((p) => existsSync(p)));
    const loose = await projects.noFolderTest(made);
    assert.ok(made.every(loose));
  });

  test("duas criadas ao mesmo tempo ficam em pastas diferentes, e as duas anotadas", async () => {
    const when = new Date(2026, 0, 2, 3, 4);
    const made = await Promise.all([projects.createNoFolder(when), projects.createNoFolder(when)]);
    assert.notEqual(made[0], made[1]);
    const loose = await projects.noFolderTest(made);
    assert.ok(made.every(loose));
  });

  test("só a pasta vazia de uma conversa que não começou é apagada", async () => {
    const empty = await projects.createNoFolder();
    await projects.discardNoFolder(empty);
    assert.ok(!existsSync(empty));
    const full = await projects.createNoFolder();
    await writeFile(path.join(full, "a.txt"), "x");
    await projects.discardNoFolder(full);
    assert.ok(existsSync(full));
  });

  test("reconhece pelo lugar e pelo nome, sem confundir com um projeto", async () => {
    const base = await projects.noFolderBase();
    assert.equal(base, path.resolve(data.folder, "Musa"));
    await rm(path.join(data.folder, "sem-pasta.json"), { force: true }); // anotação perdida
    const inside = path.join(base, "2025-03-04 0506");
    const loose = await projects.noFolderTest([inside]);
    assert.ok(loose(inside));
    assert.ok(!loose(path.join(base, "meu-site")));
    assert.ok(!loose(path.join(data.folder, "2025-03-04 0506")));
    assert.ok(!loose(base));
    assert.ok(!loose(null));
  });

  test("marca as conversas sem pasta para a barra lateral", async () => {
    const folder = await projects.createNoFolder();
    const sessions = [{ workspaceRoot: folder }, { workspaceRoot: data.folder }, { workspaceRoot: null }];
    const list = await projects.markNoFolders(sessions);
    assert.deepEqual(sessions.map((s) => s.noFolder), [true, false, false]);
    assert.ok(list.includes(folder));
  });

  test("essas pastas não entram na lista de projetos", async () => {
    const folder = await projects.createNoFolder();
    const list = await projects.listProjects([{ workspaceRoot: folder }]);
    assert.deepEqual(list, []);
    assert.equal(await projects.rememberProject(folder), folder);
    assert.deepEqual(await projects.listProjects([]), []);
    await assert.rejects(projects.addProject(folder), /conversa sem pasta/);
  });

  test("abrir: só a pasta da própria conversa, resolvida no servidor", async () => {
    const mine = await projects.createNoFolder();
    const project = path.join(data.folder, "um-projeto");
    await mkdir(project, { recursive: true });
    const roots = { sem: mine, projeto: project };
    const launched = [];
    const { UserError } = await import("../muse.mjs");
    const { routes } = feature(
      { UserError, rootFor: async (query) => roots[query.get("sessionId")] },
      { launch: (how, target) => launched.push([how, target]) },
    );
    const open = routes["POST /api/sem-pasta/abrir"];
    await open({ sessionId: "sem", path: "C:\\Windows" }); // um caminho mandado junto é ignorado
    assert.deepEqual(launched, [["abrir", mine]]);
    await assert.rejects(open({ sessionId: "projeto" }), /pasta de projeto/);
    await assert.rejects(open({ project: mine }), /inválida/);
    await rm(mine, { recursive: true });
    await assert.rejects(open({ sessionId: "sem" }), /não existe mais/);
    assert.equal(launched.length, 1);
  });
});

// No modo echo o Muse não grava conversas, então a barra lateral não as lista. A tela ganha, só para o
// teste, uma linha para cada pasta de conversa que o servidor diz ter criado.
const LIST_ECHO = `(() => {
  const real = window.fetch;
  window.asked = [];
  window.fetch = async (url, options) => {
    // O teste não abre o Explorador de verdade: guarda o que a tela pediu.
    if (String(url).includes("sem-pasta/abrir")) {
      window.asked.push(options.body);
      return new Response("{}");
    }
    const response = await real(url, options);
    if (String(url) !== "/api/overview") return response;
    const data = await response.json();
    for (const folder of new Set(data.noFolders)) {
      data.sessions.push({ sessionId: "linha-" + folder, workspaceRoot: folder, noFolder: true,
        title: folder.split("\\\\").pop(), status: "idle", attention: [], at: new Date().toISOString() });
    }
    return new Response(JSON.stringify(data));
  };
})()`;

describe("na tela", () => {
  let app;
  let browser;
  let project;
  let history;
  let base;

  const folders = async () => (await readdir(base).catch(() => [])).sort();
  const text = (selector) => `document.querySelector(${q(selector)}).textContent`;
  const chip = text("#folder");
  const rows = `[...document.querySelectorAll("#projects .project")].find((s) => s.querySelector(".project-name").textContent === "Nenhuma pasta")?.querySelectorAll(".session-row").length`;
  const menuItem = (label) => `[...document.querySelectorAll(".menu-item")].find((b) => b.textContent.includes(${q(label)}))`;

  async function send(message) {
    await browser.evaluate("document.querySelector('#input').focus()");
    await browser.type(message);
    await browser.press("Enter");
    await browser.waitFor(`${text("#transcript")}.includes(${q(`echo: ${message}`)})`, 30_000);
  }

  before(async () => {
    history = await tempFolder("historico");
    app = await startApp({ port: 4521, env: { XDG_DATA_HOME: history.folder } });
    base = path.join(app.data, "Musa");
    project = await tempFolder("projeto");
    browser = await openBrowser();
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: LIST_ECHO });
    // Começa agrupando por pasta (o padrão é a lista de Recentes); os outros agrupamentos têm teste próprio.
    await browser.send("Page.addScriptToEvaluateOnNewDocument", {
      source: "if (!localStorage.getItem('muse-web:groupBy')) localStorage.setItem('muse-web:groupBy', 'pasta')",
    });
    await browser.goto(app.url);
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await project?.remove();
    await history?.remove();
  });

  test("sem nenhum projeto: a tela oferece Nenhuma pasta e não cria nada antes da hora", async () => {
    assert.deepEqual((await app.api("overview")).projects, []);
    await browser.waitFor(`${text("#version")}.includes("echo")`);
    assert.equal(await browser.evaluate(chip), "Nenhuma pasta");
    assert.match(await browser.evaluate(text("#projects")), /Escreva a primeira mensagem/);
    assert.match(await browser.evaluate(text("#empty-rules")), /pasta só dela.*sem perguntar.*aprovação/);

    // O que depende de pasta não quebra antes de ela existir.
    await browser.click("#diff-toggle");
    await browser.waitFor(`${text("#panel")}.includes("criada quando você enviar")`);
    await browser.waitFor("document.querySelector('[aria-label=\"Arquivos\"]')");
    await browser.click('#header-extra [aria-label="Arquivos"]');
    await browser.waitFor(`${text("#panel")}.includes("criada quando você enviar")`);
    await browser.evaluate("document.querySelector('#input').focus()");
    await browser.type("@nada");
    await browser.press("Escape");
    await browser.evaluate("(() => { const box = document.querySelector('#input'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); })()");

    assert.deepEqual(await folders(), []);
    assert.deepEqual(browser.errors, []);
  });

  test("a primeira mensagem cria a pasta, e a conversa aparece em Nenhuma pasta", async () => {
    await send("primeira sem pasta");
    const made = await folders();
    assert.equal(made.length, 1);
    assert.match(made[0], NAME);
    await browser.waitFor(`${rows} === 1`);
    assert.equal(await browser.evaluate(chip), "Nenhuma pasta");
    assert.equal(await browser.evaluate(`document.querySelectorAll("#projects .project").length`), 1, "nenhum grupo por pasta");

    const overview = await app.api("overview");
    assert.deepEqual(overview.projects, []);
    assert.deepEqual(overview.noFolders.map((p) => path.basename(p)), made);
    assert.deepEqual(browser.errors, []);
  });

  test("Arquivos, @, alterações e terminal trabalham na pasta da conversa", async () => {
    const sessionId = await browser.evaluate("location.hash.slice(1)");
    const [workspaceRoot] = (await app.api("overview")).noFolders;
    assert.ok(sessionId && workspaceRoot);
    await writeFile(path.join(workspaceRoot, "anotacao-da-conversa.txt"), "oi");
    const where = `sessionId=${encodeURIComponent(sessionId)}`;

    // O painel Arquivos ficou aberto e passou a mostrar a pasta.
    await browser.waitFor(`document.querySelector(".arq-list") !== null`);
    assert.ok((await app.api(`arquivos/lista?${where}`)));
    assert.deepEqual((await app.api(`files?${where}&q=anotacao`)).files, ["anotacao-da-conversa.txt"]);
    const space = await app.api(`workspace?${where}`);
    assert.equal(space.root, workspaceRoot);

    const id = crypto.randomUUID();
    const terminal = await app.api("terminal/create", { id, sessionId, cols: 80, rows: 24 });
    assert.equal(terminal.root, workspaceRoot);
    await app.api("terminal/close", { id });
  });

  test("o chip da conversa leva aos arquivos, sem mandar caminho", async () => {
    await browser.click("#folder");
    await browser.waitFor(menuItem("Abrir a pasta dos arquivos"));
    const prints = process.env.MUSE_WEB_PRINTS;
    if (prints) await browser.screenshot(path.join(prints, "sem-pasta-conversa.png"));
    await browser.evaluate(`${menuItem("Abrir a pasta dos arquivos")}.click()`);
    const [body] = await browser.evaluate("window.asked");
    assert.deepEqual(Object.keys(JSON.parse(body)), ["sessionId"]);
  });

  test("Nova conversa a partir dela ganha outra pasta, no mesmo grupo", async () => {
    await browser.click("#new");
    await browser.waitFor(`${chip} === "Nenhuma pasta" && document.querySelector("#empty-rules")`);
    assert.equal((await folders()).length, 1);
    await send("segunda sem pasta");
    assert.equal((await folders()).length, 2);
    await browser.waitFor(`${rows} === 2`);
    assert.deepEqual((await app.api("overview")).projects, []);
    assert.deepEqual(browser.errors, []);
  });

  test("com projeto na lista, dá para escolher Nenhuma pasta no menu", async () => {
    await app.api("projects/add", { path: project.folder });
    await browser.goto(`${app.url}/`);
    const name = path.basename(project.folder);
    await browser.waitFor(`${chip}.includes(${q(name)})`);
    await browser.click("#folder");
    await browser.waitFor(menuItem("Nenhuma pasta"));
    const prints = process.env.MUSE_WEB_PRINTS;
    if (prints) await browser.screenshot(path.join(prints, "sem-pasta-menu.png"));
    await browser.evaluate(`${menuItem("Nenhuma pasta")}.click()`);
    await browser.waitFor(`${chip} === "Nenhuma pasta"`);
    // A lista atualizando não volta sozinha para o primeiro projeto.
    await app.api("projects/add", { path: project.folder });
    await send("terceira sem pasta");
    assert.equal((await folders()).length, 3);
    assert.equal(await browser.evaluate(chip), "Nenhuma pasta");
    await browser.waitFor(`${rows} === 3`);
    if (prints) await browser.screenshot(path.join(prints, "sem-pasta-barra.png"));
    assert.deepEqual((await app.api("overview")).projects.map((p) => p.name), [name]);
    assert.deepEqual(browser.errors, []);
  });

  test("as conversas sem pasta aparecem em todos os agrupamentos, e a escolha é lembrada", async () => {
    const total = await browser.evaluate("document.querySelectorAll('#projects .session-row').length");
    assert.ok(total >= 3);
    const titles = "[...document.querySelectorAll('#projects .project-name')].map((b) => b.textContent)";
    for (const [label, expected] of [["Nenhum", ["Recentes"]], ["Data", ["Recentes", "Hoje"]], ["Status", ["Recentes", "Prontas"]], ["Pasta", ["Recentes"]]]) {
      await browser.click("#projects .organize");
      await browser.waitFor(menuItem(label));
      await browser.evaluate(`${menuItem(label)}.click()`);
      const shown = await browser.evaluate(titles);
      for (const name of expected) assert.ok(shown.includes(name), `${label}: ${shown}`);
      assert.equal(await browser.evaluate("document.querySelectorAll('#projects .session-row').length"), total, label);
    }
    assert.ok((await browser.evaluate(titles)).includes("Nenhuma pasta"));
    await browser.click("#projects .organize");
    await browser.waitFor(menuItem("Status"));
    await browser.evaluate(`${menuItem("Status")}.click()`);
    assert.equal(await browser.evaluate("localStorage.getItem('muse-web:groupBy')"), "status");
    assert.deepEqual(browser.errors, []);
  });

  test("o servidor recusa o que não deve criar nem abrir pasta", async () => {
    const count = (await folders()).length;
    await assert.rejects(app.api("session/start", { noFolder: true }), { status: 400 });
    await assert.rejects(app.api("session/start", { noFolder: true, text: "   " }), { status: 400 });
    await assert.rejects(app.api("session/start", { noFolder: true, text: "oi", approvalMode: "inventado" }), { status: 400 });
    assert.equal((await folders()).length, count, "nada sobra quando a conversa não começa");

    await assert.rejects(app.api("projects/add", { path: path.join(base, (await folders())[0]) }), { status: 400 });
    await assert.rejects(app.api("sem-pasta/abrir", { sessionId: "nao-existe" }), { status: 409 });
    await assert.rejects(app.api("sem-pasta/abrir"), { status: 404 });

    const view = await app.api("session/start", { workspaceRoot: project.folder, text: "com pasta" });
    await assert.rejects(app.api("sem-pasta/abrir", { sessionId: view.sessionId }), { status: 409 });
  });

  test("o modo escolhido vale igual sem pasta", async () => {
    const view = await app.api("session/start", { noFolder: true, text: "oi", approvalMode: "plan" });
    assert.equal(view.meta.approvalMode, "plan");
    const other = await app.api("session/start", { noFolder: true, text: "oi" });
    assert.equal(other.meta.approvalMode, "promptUnmatched");
  });
});
