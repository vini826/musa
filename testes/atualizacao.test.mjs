// Mudar o próprio programa: oficina, cartão, teste da versão nova, troca e volta. Tudo em pastas temporárias:
// a "instalação" é uma cópia do código deste projeto, e nada toca as instalações de verdade.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findMuse } from "../muse.mjs";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";
import { enter, readKey } from "../chave.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP = path.join(ROOT, "mcp", "programa-mcp.mjs");
const PRINTS = process.env.MUSE_WEB_PRINTS;
const PORT = 4551;
const CODE = [
  "server.mjs", "chave.mjs", "muse.mjs", "projects.mjs", "workspace.mjs", "voice.mjs", "package.json", "package-lock.json",
  "voltar-versao.mjs", "public", "recursos", "mcp",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const hasMuse = () => {
  try {
    execFileSync(findMuse() ?? "muse", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

async function put(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}
const text = (file) => readFile(file, "utf8");

describe("mudar o próprio programa", { skip: !hasMuse() && "o Muse Code não está instalado" }, () => {
  const temps = {};
  let app;
  let origem;
  let instalacao;
  let project;
  let oficina;
  let spyFile;
  let secret; // do conector da conversa aberta na oficina
  let session;

  const installed = (name) => path.join(instalacao, name);
  const work = (name) => path.join(oficina, name);
  const env = () => ({
    XDG_CONFIG_HOME: path.join(temps.casa.folder, "config"), XDG_DATA_HOME: path.join(temps.casa.folder, "data"),
    XDG_CACHE_HOME: path.join(temps.casa.folder, "cache"), XDG_STATE_HOME: path.join(temps.casa.folder, "state"),
    USERPROFILE: temps.casa.folder, HOME: temps.casa.folder, MUSE_WEB_PROGRAMA_MCP: spyFile,
  });

  async function raw(route, { method = "POST", headers = {}, body } = {}) {
    const response = await fetch(`${app.url}/api/${route}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  }
  const internal = (ferramenta, args, token) => raw("programa/interno", {
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: { ferramenta, args },
  });
  const secretFrom = async (folder) => {
    const file = path.join(folder, "musa-conector.json");
    for (let i = 0; i < 60 && !existsSync(file); i += 1) await sleep(100);
    return existsSync(file) ? JSON.parse(await text(file)).MUSA_PROGRAMA_SEGREDO : null;
  };

  const status = () => app.api("atualizacao/estado");
  const propose = () => internal("pedir_instalacao", { resumo: "Mudei uma coisa." }, secret);
  async function install() {
    const asked = await propose();
    assert.equal(asked.status, 200, asked.error);
    const { proposta } = await status();
    return app.api("atualizacao/responder", { id: proposta.id, aceitar: true });
  }
  /** Muda um arquivo da oficina durante um teste e devolve como era. */
  async function edit(name, change) {
    const before = existsSync(work(name)) ? await text(work(name)) : null;
    await put(work(name), change(before ?? ""));
    return () => (before === null ? rm(work(name)) : put(work(name), before));
  }

  before(async () => {
    for (const name of ["casa", "origem", "instalacao", "projeto", "falso"]) temps[name] = await tempFolder(name);
    origem = temps.origem.folder;
    instalacao = temps.instalacao.folder;
    project = temps.projeto.folder;
    for (const name of CODE) {
      await cp(path.join(ROOT, name), path.join(origem, name), { recursive: true });
      await cp(path.join(ROOT, name), path.join(instalacao, name), { recursive: true });
    }
    await put(path.join(origem, "programa", "main.mjs"), "// janela\n");
    await put(path.join(origem, "CLAUDE.md"), "guia\n");
    await put(path.join(origem, ".gitignore"), "node_modules/\n");
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd: origem, stdio: "pipe" });
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "base");
    // Como no instalador: com a marca do PowerShell no começo do arquivo.
    await put(installed("origem.json"), `\uFEFF${JSON.stringify({ pasta: origem, quando: "1" })}`);
    await cp(path.join(ROOT, "node_modules"), installed("node_modules"), { recursive: true });

    spyFile = path.join(temps.falso.folder, "espiao.mjs");
    await put(spyFile, `import { writeFileSync } from "node:fs";\nwriteFileSync("musa-conector.json", JSON.stringify(process.env));\nawait import(${JSON.stringify(pathToFileURL(MCP).href)});\n`);
    app = await startApp({ port: PORT, env: { ...env(), MUSE_WEB_INSTALACAO: instalacao } });
    oficina = path.join(app.data, "oficina");
    await app.api("projects/add", { path: project });
  });

  after(async () => {
    await app?.stop();
    for (const temp of Object.values(temps)) await temp.remove();
  });

  test("o pedido vira cartão; o clique abre a oficina numa conversa nova, sem tocar a instalação", async () => {
    let view = await app.api("session/start", { workspaceRoot: project, text: "oi" });
    const estado = await app.api(`programa/estado?sessionId=${view.sessionId}`);
    await app.api("programa/liberar", { project: estado.pasta });
    await rm(path.join(project, "musa-conector.json"), { force: true });
    view = await app.api("session/start", { workspaceRoot: project, text: "oi" });
    const token = await secretFrom(view.meta.workspaceRoot);
    assert.ok(token, app.log());

    const asked = await internal("pedir_oficina", { pedido: "Deixe o botão azul" }, token);
    assert.equal(asked.status, 200, asked.error);
    assert.match(asked.texto, /cartão/);
    assert.ok(!existsSync(oficina), "antes do clique não há oficina");
    const [card] = (await app.api(`programa/pedidos?sessionId=${view.sessionId}`)).pedidos;
    assert.equal(card.linhas[0].valor, "Deixe o botão azul");
    const done = await app.api("programa/pedido", { id: card.id, aceitar: true });
    assert.equal(done.estado, "feito", done.mensagem);

    assert.ok(existsSync(work("server.mjs")) && existsSync(work(".git")) && existsSync(work("CLAUDE.md")), "clone da origem");
    assert.equal(execFileSync("git", ["remote"], { cwd: oficina, encoding: "utf8" }), "", "sem caminho de volta para a origem");
    secret = await secretFrom(oficina);
    assert.ok(secret, `o conector não ligou na oficina\n${app.log()}`);
    const overview = await app.api("overview");
    session = Object.keys(overview.names).find((id) => overview.names[id].startsWith("Oficina:"));
    assert.ok(session);
  });

  test("sem mudança, dependências e janela do programa não passam", async () => {
    assert.match((await propose()).error, /nenhuma diferença/);
    for (const name of ["package.json", "programa/main.mjs", "voltar-versao.mjs", "instalar.ps1"]) {
      const restore = await edit(name, (old) => `${old}\n `);
      const answer = await propose();
      assert.equal(answer.status, 409, name);
      assert.match(answer.error, /não entra por aqui/, name);
      await restore();
    }
    const restore = await edit("recursos/programa.exe", () => "MZ");
    assert.match((await propose()).error, /não é código/);
    await restore();
  });

  test("o cartão mostra as mudanças; só o clique, com o cookie, instala; dá para voltar", async () => {
    const original = await text(installed("public/style.css"));
    await edit("public/style.css", (old) => `${old}\n/* azul */\n`);
    await edit("recursos/novidade.mjs", () => "export default () => ({ routes: { \"GET /api/novidade/oi\": () => ({ oi: 1 }) } });\n");
    assert.match((await propose()).texto, /Nada foi instalado/);
    const { proposta } = await status();
    assert.deepEqual(proposta.arquivos.map((a) => [a.caminho, a.tipo]), [["public/style.css", "mudado"], ["recursos/novidade.mjs", "novo"]]);
    assert.match(proposta.avisos.join(" "), /passa a rodar no seu computador/);
    const { arquivos } = await app.api(`atualizacao/mudancas?id=${proposta.id}`);
    assert.match(arquivos[0].diff, /^\+\/\* azul \*\/$/m);
    assert.equal(await text(installed("public/style.css")), original, "propor não instala");
    const sneaky = await raw("atualizacao/responder", {
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` }, body: { id: proposta.id, aceitar: true },
    });
    assert.equal(sneaky.status, 403, "o segredo do conector não responde o cartão");

    // Mudar a oficina depois não troca o que a pessoa viu no cartão.
    await edit("public/style.css", (old) => `${old}\n/* escondido */\n`);
    const done = await app.api("atualizacao/responder", { id: proposta.id, aceitar: true });
    assert.equal(done.estado, "instalado", `${done.mensagem}\n${app.log()}`);
    assert.match(done.mensagem, /abra de novo/);
    const now = await text(installed("public/style.css"));
    assert.ok(now.includes("/* azul */") && !now.includes("escondido"));
    assert.ok(existsSync(installed("recursos/novidade.mjs")));
    assert.match(await text(path.join(app.data, "Voltar à versão anterior.cmd")), /voltar-versao\.mjs/);
    assert.equal((await status()).versoes.length, 1);
    assert.ok(!(await readdir(instalacao)).some((n) => n.startsWith(".ensaio")), "o teste não deixa sobra");
    assert.match((await internal("ver", { o_que: "programa" }, secret)).texto, /pedir_oficina/);

    assert.match((await app.api("atualizacao/voltar", {})).mensagem, /Voltei/);
    assert.equal(await text(installed("public/style.css")), original);
    assert.ok(!existsSync(installed("recursos/novidade.mjs")));
    await assert.rejects(app.api("atualizacao/voltar", {}), /Não há versão anterior/);
    await rm(work("recursos/novidade.mjs"));
    await put(work("public/style.css"), original);
  });

  test("byte nulo não esconde código, e um cartão esperando não é trocado por outro", async () => {
    const restoreScript = await edit("public/markdown.js", (old) => `${old}\n/* \0 */\n`);
    assert.match((await propose()).error, /não são texto/);
    await restoreScript();

    const restore = await edit("public/style.css", (old) => `${old}\n/* um */\n`);
    assert.equal((await propose()).status, 200);
    const first = (await status()).proposta;
    assert.equal((await propose()).status, 200, "a mesma mudança não cria outro cartão");
    await edit("public/style.css", (old) => `${old}\n/* dois */\n`);
    assert.match((await propose()).error, /Já há um cartão/);
    assert.equal((await status()).proposta.id, first.id, "o cartão que a pessoa lê continua o mesmo");
    await app.api("atualizacao/responder", { id: first.id, aceitar: false });
    assert.equal((await propose()).status, 200);
    await app.api("atualizacao/responder", { id: (await status()).proposta.id, aceitar: false });
    await restore();
  });

  const BROKEN = {
    "erro de escrita": ["public/panel.js", (old) => `${old}\nconst = ;\n`, /erro de escrita.*panel\.js/s],
    "importação que não existe": ["public/panel.js", (old) => `import { naoExiste } from "./base.js";\n${old}`, /não se encaixam.*naoExiste/s],
    "servidor que não liga": ["server.mjs", (old) => `throw new Error("quebrei");\n${old}`, /não ligou.*quebrei/s],
    "recurso que não carrega": ["recursos/ruim.mjs", () => "export default () => { throw new Error(\"ruim\"); };\n", /não carregou.*ruim/s],
    "tela que dá erro ao abrir": ["public/app.js", (old) => `${old}\nnull.abrir();\n`, /tela nova/],
    "parte da tela que falha": ["public/recursos/ruim.js", () => "export default () => { throw new Error(\"tela ruim\"); };\n", /tela ruim/],
  };

  for (const [label, [name, change, message]] of Object.entries(BROKEN)) {
    test(`versão nova com ${label} não é instalada`, async () => {
      const before = existsSync(installed(name)) ? await text(installed(name)) : null;
      const restore = await edit(name, change);
      try {
        const done = await install();
        assert.equal(done.estado, "falhou");
        assert.match(done.mensagem, message);
        assert.match(done.mensagem, /nada foi instalado/);
        assert.equal(existsSync(installed(name)) ? await text(installed(name)) : null, before);
        assert.equal((await status()).versoes.filter((v) => !v.desfeita).length, 0);
      } finally {
        await restore();
      }
    });
  }

  test("o script de volta funciona sozinho, e não desfaz por cima de uma atualização", async () => {
    const original = await text(installed("public/style.css"));
    const script = () => execFileSync(process.execPath, [installed("voltar-versao.mjs")], { env: { ...process.env, MUSE_WEB_DATA: app.data }, encoding: "utf8", stdio: "pipe" });
    await edit("public/style.css", (old) => `${old}\n/* verde */\n`);
    assert.equal((await install()).estado, "instalado");
    // Mesmo com o programa instalado quebrado.
    const server = await text(installed("server.mjs"));
    await writeFile(installed("server.mjs"), "quebrado(");
    assert.match(script(), /voltou/);
    assert.equal(await text(installed("public/style.css")), original);
    await writeFile(installed("server.mjs"), server);

    assert.equal((await install()).estado, "instalado", "a oficina continua valendo depois de voltar");
    await put(installed("origem.json"), { pasta: origem, quando: "2" }); // o instalador rodou de novo
    assert.throws(script, /atualizado depois/);
    assert.match(await text(installed("public/style.css")), /verde/);
    await writeFile(installed("public/style.css"), original);
    await put(work("public/style.css"), original);
  });

  test("com o programa atualizado por fora, a oficina velha não instala e é refeita", async () => {
    await appendFile(installed("public/style.css"), "\n/* novidade oficial */\n");
    await edit("public/panel.js", (old) => `${old}\n// minha mudança\n`);
    assert.match((await propose()).error, /foi atualizado/);
    await rm(work("musa-conector.json"));
    const opened = await app.api("atualizacao/oficina", { pedido: "de novo" });
    assert.match(await text(work("public/style.css")), /novidade oficial/);
    assert.ok(!(await text(work("public/panel.js"))).includes("minha mudança"));
    const kept = (await readdir(app.data)).find((n) => n.startsWith("oficina-antiga-"));
    assert.match(await text(path.join(app.data, kept, "public", "panel.js")), /minha mudança/);
    assert.match(opened.mensagem, /guardada/);
    session = opened.sessionId;
    secret = await secretFrom(oficina);
    assert.ok(secret);
  });

  test("na tela: cartão, mudanças, recusa e /versao", async () => {
    await edit("public/style.css", (old) => `${old}\n/* na tela <b>x</b> */\n`);
    const browser = await openBrowser(`${app.url}/#${session}`);
    try {
      await browser.waitFor("document.querySelector('#transcript .bubble, #transcript .user')");
      assert.equal((await propose()).status, 200);
      await browser.waitFor("document.querySelector('.musa-install.esperando')");
      await browser.evaluate("document.querySelector('.musa-see').click()");
      await browser.waitFor("document.querySelector('.musa-changes .add')");
      assert.match(await browser.evaluate("document.querySelector('.musa-changes pre').textContent"), /<b>x<\/b>/);
      if (PRINTS) await browser.screenshot(path.join(PRINTS, "atualizacao-mudancas.png"));
      await browser.evaluate("document.querySelector('.musa-versao').close()");
      if (PRINTS) await browser.screenshot(path.join(PRINTS, "atualizacao-cartao.png"));
      await browser.evaluate("document.querySelector('.musa-no').click()");
      await browser.waitFor("document.querySelector('.musa-install.recusado')");
      await browser.evaluate("document.querySelector('#input').focus()");
      await browser.type("/versao");
      await browser.waitFor("document.body.textContent.includes('Mudanças no programa e voltar')");
      await browser.press("Enter");
      await browser.waitFor("document.querySelector('.musa-versao .musa-look')");
      assert.match(await browser.evaluate("document.querySelector('.musa-versao').textContent"), /desfeita/);
      assert.deepEqual(browser.errors, []);
    } finally {
      await browser.close();
    }
  });

  test("no programa, instalar reinicia o servidor com o código que o programa entende", async () => {
    await app.stop();
    app = null;
    const data = await tempFolder("reinicio");
    temps.reinicio = data;
    const url = `http://127.0.0.1:${PORT}`;
    // No mesmo arranjo de verdade: a instalação dentro da pasta de dados.
    const appFolder = path.join(data.folder, "app");
    await cp(instalacao, appFolder, { recursive: true });
    const style = path.join(appFolder, "public", "style.css");
    const original = await text(style);
    // Como o programa (Electron) faz: canal aberto e o aviso de que ele sabe reiniciar.
    const child = spawn(process.execPath, ["server.mjs", "--no-open"], {
      cwd: appFolder, stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, ...env(), PORT: String(PORT), MUSE_WEB_DATA: data.folder, MUSE_WEB_PROVIDER: "echo", MUSA_REINICIA: "1" },
    });
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      for (let i = 0; !log.includes("Musa em"); i += 1) {
        assert.ok(i < 100 && child.exitCode === null, log);
        await sleep(100);
      }
      const cookie = await enter(readKey(data.folder), PORT);
      const api = async (route, body) => (await fetch(`${url}/api/${route}`, {
        method: body ? "POST" : "GET", headers: { cookie, "Content-Type": "application/json" }, body: body && JSON.stringify(body),
      })).json();
      await api("atualizacao/oficina", { pedido: "mude" });
      const shop = path.join(data.folder, "oficina", "public", "style.css");
      await appendFile(shop, "\n/* reinício */\n");
      const { proposta } = await api("atualizacao/propor", { sessionId: null, resumo: "x" });
      let done = await api("atualizacao/responder", { id: proposta.id, aceitar: true });
      for (let i = 0; done.error && i < 20; i += 1) { // a conversa da oficina ainda respondendo
        await sleep(300);
        done = await api("atualizacao/responder", { id: proposta.id, aceitar: true });
      }
      assert.equal(done.estado, "instalado", `${done.mensagem ?? done.error}\n${log}`);
      assert.match(done.mensagem, /reiniciar/);
      assert.equal(await Promise.race([exited, sleep(20_000).then(() => "não saiu")]), 75, log);
      assert.match(await text(style), /reinício/);
      if (process.platform !== "win32") return;
      // O arquivo de dois cliques, com o caminho relativo à pasta de dados.
      const shortcut = path.join(data.folder, "Voltar à versão anterior.cmd");
      assert.match(await text(shortcut), /%~dp0app\\voltar-versao\.mjs/);
      const output = execFileSync("cmd.exe", ["/d", "/c", shortcut], { env: { ...process.env, MUSE_WEB_DATA: "" }, input: "\r\n", encoding: "utf8" });
      assert.match(output, /voltou/);
      assert.equal(await text(style), original);
    } finally {
      child.kill();
    }
  });
});
