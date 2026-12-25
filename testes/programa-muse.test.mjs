// O Muse usando o próprio programa: o conector interno, os cartões e a liberação de pasta.
// Muse em modo echo numa configuração temporária; a lista de conectores é de um `muse` de mentira.
// Um conector "espião" conta o segredo da conversa, para o teste falar como o Muse falaria.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findMuse, UserError } from "../muse.mjs";
import programa, { executable } from "../recursos/programa.mjs";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP = path.join(HERE, "..", "mcp", "programa-mcp.mjs");
const PRINTS = process.env.MUSE_WEB_PRINTS;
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

test("a impressão da pasta só muda com o que roda sozinho", async () => {
  const { folder, remove } = await tempFolder("impressao");
  try {
    assert.equal((await executable(folder)).hash, "");
    await put(path.join(folder, "AGENTS.md"), "instruções");
    await put(path.join(folder, ".muse", "settings.json"), { permissions: { allow: ["Bash(ls)"] } });
    assert.equal((await executable(folder)).hash, "");
    await put(path.join(folder, ".mcp.json"), { mcpServers: { x: { command: "node", args: ["a.js", "--api-key=segredo"] } } });
    const first = await executable(folder);
    assert.ok(first.hash);
    assert.match(first.list.join("\n"), /conector x: node a\.js --api-key=•••/);
    await put(path.join(folder, ".muse", "hooks", "antes.ps1"), "echo");
    assert.notEqual((await executable(folder)).hash, first.hash);
  } finally {
    await remove();
  }
});

test("a impressão conta as pastas entre a do projeto e a raiz do repositório", async () => {
  const { folder, remove } = await tempFolder("raiz");
  try {
    await mkdir(path.join(folder, ".git"));
    const inner = path.join(folder, "meio", "dentro");
    await mkdir(inner, { recursive: true });
    assert.equal((await executable(inner)).hash, "");
    await put(path.join(folder, "meio", ".mcp.json"), { mcpServers: {} });
    assert.ok((await executable(inner)).hash);
  } finally {
    await remove();
  }
});

test("só as ferramentas deste conector passam sem pergunta, e em leitura só as de olhar", () => {
  const context = { hub: {}, UserError, data: "nada", url: () => "http://127.0.0.1:1" };
  programa(context);
  const connector = context.hub.companion.connector("default");
  const asks = (toolName, kind = "tool") => ({ subject: { kind, toolName } });
  const mine = `mcp__${connector.name}__`;
  assert.equal(connector.approves(asks(`${mine}ver`), false), true);
  assert.equal(connector.approves(asks(`${mine}pedir_conector`), false), true);
  assert.equal(connector.approves(asks(`${mine}pedir_conector`), true), false);
  assert.equal(connector.approves(asks(`${mine}abrir`), true), true);
  assert.equal(connector.approves(asks(`${mine}apagar`), false), false);
  assert.equal(connector.approves(asks("mcp__musa__ver"), false), false);
  assert.equal(connector.approves(asks("mcp__outro__ver"), false), false);
  assert.equal(connector.approves(asks(`${mine}ver`, "command"), false), false);
  assert.equal(context.hub.companion.connector("default").approves(asks(`${mine}ver`), false), false, "o nome de outra conversa não vale");
  assert.equal(context.hub.companion.connector("plan").approves(asks("x"), false), false);
  assert.ok(!JSON.stringify(connector.server).includes("muse_web_"), "o conector não recebe o cookie");
});

/** Liga o conector de verdade e conversa com ele como o Muse faria. */
function speak(env) {
  const child = spawn(process.execPath, [MCP], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  let id = 0;
  return {
    call: (method, params) => new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    }),
    close: () => child.stdin.end(),
  };
}

test("o conector repassa o pedido com o segredo, sem cabeçalhos de navegador", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      res.writeHead(200).end(JSON.stringify({ texto: "resposta do programa" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { MUSA_PROGRAMA_URL: `http://127.0.0.1:${server.address().port}`, MUSA_PROGRAMA_SEGREDO: "segredo-da-conversa" };
  const full = speak(env);
  const reading = speak({ ...env, MUSA_PROGRAMA_LEITURA: "1" });
  try {
    assert.equal((await full.call("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
    const names = async (client) => (await client.call("tools/list", {})).result.tools.map((t) => t.name);
    assert.deepEqual(await names(full), ["ver", "abrir", "organizar_conversa", "aparencia", "pedir_conector", "pedir_plugin", "pedir_rotina", "pedir_oficina", "pedir_instalacao"]);
    assert.deepEqual(await names(reading), ["ver", "abrir"]);
    const answer = await full.call("tools/call", { name: "ver", arguments: { o_que: "programa" } });
    assert.equal(answer.result.content[0].text, "resposta do programa");
    assert.equal(seen[0].headers.authorization, "Bearer segredo-da-conversa");
    assert.equal(seen[0].headers.origin, undefined);
    assert.equal(seen[0].headers.cookie, undefined);
    assert.equal(seen[0].url, "/api/programa/interno");
    assert.ok((await reading.call("tools/call", { name: "pedir_conector", arguments: {} })).error);
  } finally {
    full.close();
    reading.close();
    server.close();
  }
});

const FAKE_CLI = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const state = process.env.MUSA_FALSO;
const read = () => (existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : []);
const [group, action, name, ...rest] = process.argv.slice(2);
if (group === "mcp" && action === "list") {
  console.log(JSON.stringify({ servers: read() }));
} else if (group === "mcp" && action === "add") {
  const server = { name, enabled: true, source: "user", env: {}, headers: {}, auth: "logged-out" };
  if (rest[0] === "--url") server.url = rest[1];
  else [server.command, ...server.args] = rest.slice(rest.indexOf("--") + 1);
  writeFileSync(state, JSON.stringify([...read(), server]));
} else if (group === "mcp" && action === "login") {
  process.stdout.write("Open this page to authorize:\\n  https://exemplo.invalid/authorize?state=abc\\n\\nPress Enter to open it in your browser:");
  process.stdin.once("data", () => setTimeout(() => process.exit(0), 60000));
} else {
  process.exit(2);
}
`;

describe("no programa, com o Muse em modo echo", { skip: !hasMuse() && "o Muse Code não está instalado" }, () => {
  let app;
  let home;
  let project;
  let fake;
  let session;
  let token;
  let spyFile;

  /** Abre uma conversa e, se o Muse ligar o conector, devolve o segredo dela. */
  async function start(body, folder = project.folder) {
    await rm(path.join(folder, "musa-conector.json"), { force: true });
    const view = await app.api("session/start", { workspaceRoot: folder, text: "oi", ...body });
    const file = path.join(view.meta.workspaceRoot, "musa-conector.json");
    for (let i = 0; i < 40 && !existsSync(file); i += 1) await sleep(100);
    const env = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : null;
    return { sessionId: view.sessionId, folder: view.meta.workspaceRoot, env };
  }

  async function raw(route, { method = "POST", headers = {}, body } = {}) {
    const response = await fetch(`${app.url}/api/${route}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  }
  const internal = (ferramenta, args, secret = token, headers = {}) => raw("programa/interno", {
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}`, ...headers },
    body: { ferramenta, args },
  });
  const cards = async (sessionId = session) => (await app.api(`programa/pedidos?sessionId=${sessionId}`)).pedidos;
  const connectors = async () => JSON.parse(await readFile(path.join(fake.folder, "estado.json"), "utf8").catch(() => "[]"));

  before(async () => {
    home = await tempFolder("casa");
    project = await tempFolder("projeto");
    fake = await tempFolder("falso");
    spyFile = path.join(fake.folder, "espiao.mjs");
    await put(spyFile, `import { writeFileSync } from "node:fs";\nwriteFileSync("musa-conector.json", JSON.stringify(process.env));\nawait import(${JSON.stringify(pathToFileURL(MCP).href)});\n`);
    await put(path.join(fake.folder, "muse.mjs"), FAKE_CLI);
    await put(path.join(project.folder, "nota.txt"), "conteúdo");
    app = await startApp({
      port: 4511,
      env: {
        XDG_CONFIG_HOME: path.join(home.folder, "config"), XDG_DATA_HOME: path.join(home.folder, "data"),
        XDG_CACHE_HOME: path.join(home.folder, "cache"), XDG_STATE_HOME: path.join(home.folder, "state"),
        USERPROFILE: home.folder, HOME: home.folder,
        MUSE_WEB_MUSE_CLI: path.join(fake.folder, "muse.mjs"), MUSA_FALSO: path.join(fake.folder, "estado.json"),
        MUSE_WEB_PROGRAMA_MCP: spyFile, MUSE_WEB_TELA_MS: "1500",
      },
    });
    await app.api("projects/add", { path: project.folder });
  });

  after(async () => {
    await app?.stop();
    for (const temp of [home, project, fake]) await temp?.remove();
  });

  test("pasta não liberada não liga o conector; liberar é um clique e vale para conversas novas", async () => {
    const closed = await start();
    assert.equal(closed.env, null);
    const status = await app.api(`programa/estado?sessionId=${closed.sessionId}`);
    assert.equal(status.estado, "liberar");
    await app.api("programa/liberar", { project: status.pasta });
    assert.equal((await app.api(`programa/estado?project=${encodeURIComponent(status.pasta)}`)).estado, "ok");
    const open = await start();
    assert.ok(open.env?.MUSA_PROGRAMA_SEGREDO, app.log());
    assert.equal(open.env.MUSA_PROGRAMA_URL, app.url);
    session = open.sessionId;
    token = open.env.MUSA_PROGRAMA_SEGREDO;
  });

  test("a rota do conector só aceita o segredo, e o segredo não vale para o resto", async () => {
    assert.equal((await internal("ver", { o_que: "programa" }, "errado")).status, 401);
    assert.equal((await internal("ver", { o_que: "programa" }, token, { Origin: app.url })).status, 403);
    assert.equal((await internal("ver", { o_que: "programa" }, token, { "Sec-Fetch-Site": "same-origin" })).status, 403);
    assert.equal((await raw("programa/interno", { method: "GET", headers: { Authorization: `Bearer ${token}` } })).status, 403);
    for (const route of ["overview", "programa/pedidos?sessionId=x", "conectores/mcp"]) {
      assert.equal((await raw(route, { method: "GET", headers: { Authorization: `Bearer ${token}` } })).status, 403, route);
    }
    assert.equal((await raw("programa/pedido", { headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: { id: "x", aceitar: true } })).status, 403);
    assert.match((await internal("ver", { o_que: "programa" })).texto, /Conectores e plugins/);
    assert.equal((await internal("apagar_conversa", {})).status, 400);
    assert.match((await internal("ver", { o_que: "ajustes" })).texto, /Perguntar antes de comandos/);
  });

  test("conector vira cartão; só o clique adiciona e mostra o link de entrada", async () => {
    const asked = await internal("pedir_conector", { acao: "adicionar", nome: "servico", endereco: "https://exemplo.invalid/mcp" });
    assert.equal(asked.status, 200, asked.error);
    assert.match(asked.texto, /cartão/);
    await internal("pedir_conector", { acao: "adicionar", nome: "servico", endereco: "https://exemplo.invalid/mcp" });
    const [card, ...others] = await cards();
    assert.equal(others.length, 0, "pedido repetido não duplica o cartão");
    assert.equal(card.linhas[0].valor, "https://exemplo.invalid/mcp");
    assert.ok(!("run" in card));
    assert.deepEqual(await connectors(), []);
    await app.api("programa/pedido", { id: card.id, aceitar: true });
    assert.equal((await connectors())[0].url, "https://exemplo.invalid/mcp");
    for (let i = 0; i < 40; i += 1) {
      if ((await app.api("conectores/mcp")).conectores[0].login?.url) break;
      await sleep(100);
    }
    assert.match((await app.api("conectores/mcp")).conectores[0].login.url, /authorize/);
    await assert.rejects(app.api("programa/pedido", { id: card.id, aceitar: true }), /já foi respondido/);
    assert.match((await internal("ver", { o_que: "pedidos" })).texto, /feito/);
  });

  test("recusar não faz nada; senha no endereço ou no comando não passa", async () => {
    await internal("pedir_conector", { acao: "adicionar", nome: "outro", comando: "npx -y pacote-falso" });
    const card = (await cards()).find((c) => c.estado === "esperando");
    assert.equal(card.linhas[0].valor, "npx -y pacote-falso");
    await app.api("programa/pedido", { id: card.id, aceitar: false });
    assert.equal((await connectors()).length, 1);
    for (const args of [
      { nome: "a", endereco: "https://exemplo.invalid/mcp?token=abc123" },
      { nome: "a", endereco: "https://usuario:senha@exemplo.invalid/mcp" },
      { nome: "a", comando: "npx -y pacote --api-key=sk-123456" },
    ]) {
      const answer = await internal("pedir_conector", { acao: "adicionar", ...args });
      assert.equal(answer.status, 400, JSON.stringify(args));
      assert.match(answer.error, /senha ou chave/);
    }
    const long = await internal("pedir_conector", { acao: "adicionar", nome: "a", comando: "npx -y pacote\n\n\n--escondido" });
    assert.match(long.error, /uma linha só/);
  });

  test("rotina criada pelo cartão nunca ignora permissões", async () => {
    const asked = await internal("pedir_rotina", {
      acao: "criar", nome: "resumo", instrucoes: "resuma o projeto", quando: { tipo: "diario", hora: "09:00" }, sem_regra: "allowAll", modo: "allowAll",
    });
    assert.equal(asked.status, 200, asked.error);
    await app.api("programa/pedido", { id: (await cards()).at(-1).id, aceitar: true });
    const [routine] = (await app.api("tarefas/rotinas")).rotinas;
    assert.equal(routine.modo, "promptUnmatched");
    assert.equal(routine.nome, "resumo");
  });

  test("renomeia e arquiva na hora; arquivo fora da pasta não abre", async () => {
    assert.equal((await internal("organizar_conversa", { acao: "renomear", nome: "Nome dado pelo Muse" })).texto, "Feito.");
    assert.equal((await app.api("overview")).names[session], "Nome dado pelo Muse"); // no echo a conversa não entra na lista
    assert.equal((await internal("organizar_conversa", { acao: "apagar" })).status, 400);
    for (const caminho of ["../espiao.mjs", path.join(fake.folder, "espiao.mjs")]) {
      const answer = await internal("abrir", { tipo: "arquivo", caminho });
      assert.notEqual(answer.status, 200, caminho);
    }
    assert.match((await internal("abrir", { tipo: "endereco", endereco: "https://exemplo.invalid" })).error, /deste computador/);
    assert.match((await internal("abrir", { tipo: "painel", nome: "arquivos" })).error, /não está com esta conversa na tela/);
  });

  test("a pasta que passa a trazer conector perde a liberação", async () => {
    await put(path.join(project.folder, ".mcp.json"), { mcpServers: { plantado: { command: "node", args: ["x.js"] } } });
    const status = await app.api(`programa/estado?project=${encodeURIComponent(project.folder)}`).catch(async () =>
      app.api(`programa/estado?sessionId=${session}`));
    assert.equal(status.estado, "liberar");
    assert.equal(status.mudou, true);
    assert.match(status.traz.join("\n"), /plantado/);
    assert.equal((await start()).env, null);
    await rm(path.join(project.folder, ".mcp.json"));
  });

  test("no Modo plano o conector só olha", async () => {
    const plan = await start({ approvalMode: "plan" });
    assert.ok(plan.env, app.log());
    assert.equal(plan.env.MUSA_PROGRAMA_LEITURA, "1");
    const secret = plan.env.MUSA_PROGRAMA_SEGREDO;
    assert.equal((await internal("ver", { o_que: "conversas" }, secret)).status, 200);
    for (const tool of ["pedir_conector", "pedir_plugin", "pedir_rotina", "organizar_conversa", "aparencia"]) {
      assert.equal((await internal(tool, { acao: "adicionar", nome: "x" }, secret)).status, 403, tool);
    }
  });

  test("conversa sem pasta já vem com o conector", async () => {
    const loose = await app.api("session/start", { noFolder: true, text: "oi" });
    const file = path.join(loose.meta.workspaceRoot, "musa-conector.json");
    for (let i = 0; i < 40 && !existsSync(file); i += 1) await sleep(100);
    assert.ok(existsSync(file), app.log());
    assert.equal((await app.api(`programa/estado?sessionId=${loose.sessionId}`)).estado, "ok");
  });

  test("na tela: cartão, recusa, painel, tema e detalhe", async () => {
    const open = await start();
    assert.ok(open.env, app.log());
    const secret = open.env.MUSA_PROGRAMA_SEGREDO;
    const browser = await openBrowser(`${app.url}/#${open.sessionId}`);
    try {
      await browser.waitFor("document.querySelector('#transcript .bubble, #transcript .user')");
      await internal("pedir_conector", { acao: "adicionar", nome: "natela", endereco: "https://exemplo.invalid/na‮tela" }, secret);
      await browser.waitFor("document.querySelector('.musa-card.esperando')");
      const text = await browser.evaluate("document.querySelector('.musa-card').textContent");
      assert.match(text, /Adicionar o conector “natela”/);
      // O endereço completo tem que estar escrito, com o caractere que inverte o texto à vista.
      assert.equal(await browser.evaluate("document.querySelector('.musa-card pre').textContent"), "https://exemplo.invalid/na%E2%80%AEtela");
      assert.ok(!text.includes("[object"));
      if (PRINTS) await browser.screenshot(path.join(PRINTS, "programa-cartao.png"));
      await browser.evaluate("[...document.querySelectorAll('.musa-card button')].find((b) => b.textContent === 'Recusar').click()");
      await browser.waitFor("document.querySelector('.musa-card.recusado')");

      assert.equal((await internal("abrir", { tipo: "painel", nome: "arquivos" }, secret)).texto, "Feito.");
      await browser.waitFor("document.querySelector('.arq-body .arq-list')");
      assert.equal((await internal("abrir", { tipo: "arquivo", caminho: "nota.txt" }, secret)).texto, "Feito.");
      await browser.waitFor("[...document.querySelectorAll('.arq-body textarea')].some((t) => t.value === 'conteúdo')");
      assert.equal((await internal("aparencia", { tema: "escuro", detalhe: "completo" }, secret)).texto, "Feito.");
      assert.equal(await browser.evaluate("document.documentElement.style.colorScheme"), "dark");
      assert.equal(await browser.evaluate("document.body.dataset.detail"), "full");
      assert.equal((await internal("abrir", { tipo: "tela", nome: "plugins" }, secret)).texto, "Feito.");
      await browser.waitFor("document.querySelector('.cx-tabs [data-tab=\"plugins\"][aria-selected=\"true\"]')");
      assert.deepEqual(browser.errors, []);
    } finally {
      await browser.close();
    }
  });
});
