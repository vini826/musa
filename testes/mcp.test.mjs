// O conector MCP, falando o protocolo de verdade com o processo, contra um Muse Web de teste (modo echo).
// Entre os dois vai um atravessador que anota tudo o que o conector pede e finge o que o echo não faz
// (pedido de aprovação e edição de arquivo).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startApp, tempFolder } from "./apoio.mjs";
import { entryUrl, proof, readKey } from "../chave.mjs";

const MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp", "muse-mcp.mjs");
const APP_PORT = 4471;
const PROXY_PORT = 4473;
const CLOSED_PORT = 4477;

let app;
let project;
let outside;
let proxy;
let mcp;
let taskId;

const calls = []; // o que o conector pediu ao Muse Web
const fake = { approval: false, patch: false };

function startProxy() {
  const server = createServer(async (req, res) => {
    // A entrada vale para uma porta só: o atravessador responde pela porta dele, com a mesma chave.
    const asked = new URL(req.url, "http://x");
    if (req.method === "HEAD") {
      res.writeHead(200, { "X-Muse-Prova": proof(readKey(app.data), PROXY_PORT, asked.searchParams.get("prova")) ?? "" });
      return res.end();
    }
    if (asked.pathname === "/entrar") req.url = entryUrl(readKey(app.data), APP_PORT).slice(`http://127.0.0.1:${APP_PORT}`.length);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const route = req.url.split("?")[0];
    calls.push({ method: req.method, route, body: body.length ? JSON.parse(body) : undefined });

    if (fake.patch && route === "/api/session/output") {
      res.writeHead(200, { "Content-Type": "application/json" });
      const file = { path: path.join(project.folder, "src", "novo.txt"), hunks: [{ lines: ["+um", "+dois", "-tres", " quatro"] }] };
      return res.end(JSON.stringify({ content: JSON.stringify({ files: [file] }), eof: true }));
    }

    const upstream = request(
      { host: "127.0.0.1", port: APP_PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${APP_PORT}` } },
      async (answer) => {
        const parts = [];
        for await (const part of answer) parts.push(part);
        let out = Buffer.concat(parts);
        if (route === "/api/session/open" && answer.statusCode === 200) {
          const view = JSON.parse(out);
          if (fake.approval) {
            view.meta.running = true;
            view.meta.approvals = [{
              approvalId: "a1", requirement: { approvalId: "a1", sourceIndex: 0 }, toolName: "powershell",
              subject: { kind: "shell", command: "npm test\u200b" }, choices: [{ choiceId: "allow_once", decision: "approved" }],
            }];
          }
          if (fake.patch) {
            view.items.push({
              itemId: "p1", kind: "toolCall", status: "completed", tool: "write_file",
              patchRef: "ref-1", patchSummary: { files: 1, added: 2, removed: 1 }, args: "{}",
            });
          }
          out = Buffer.from(JSON.stringify(view));
        }
        const headers = { ...answer.headers, "content-length": out.length };
        delete headers["transfer-encoding"];
        res.writeHead(answer.statusCode, headers);
        res.end(out);
      },
    );
    upstream.end(body);
  });
  return new Promise((resolve) => server.listen(PROXY_PORT, "127.0.0.1", () => resolve(server)));
}

/** Sobe o conector e conversa com ele como um cliente MCP. */
function startMcp(env) {
  const child = spawn(process.execPath, [MCP], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  const noise = []; // linhas no stdout que não são do protocolo
  const unmatched = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return noise.push(line);
    }
    if (message.jsonrpc !== "2.0") noise.push(line);
    const resolve = waiting.get(message.id);
    if (resolve) resolve(message);
    else unmatched.push(message);
    waiting.delete(message.id);
  });
  let next = 0;
  const write = (message) => child.stdin.write(typeof message === "string" ? `${message}\n` : `${JSON.stringify(message)}\n`);
  const rpc = (method, params) => new Promise((resolve, reject) => {
    next += 1;
    const id = next;
    const timer = setTimeout(() => reject(new Error(`sem resposta para ${method}: ${stderr}`)), 30_000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    write({ jsonrpc: "2.0", id, method, ...(params && { params }) });
  });
  return {
    child, rpc, write, noise, unmatched,
    stderr: () => stderr,
    get lastId() { return next; },
    async tool(name, args = {}) {
      const { result, error } = await rpc("tools/call", { name, arguments: args });
      assert.equal(error, undefined);
      return { text: result.content[0].text, isError: result.isError };
    },
    async stop() {
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.stdin.end();
      return gone;
    },
  };
}

before(async () => {
  app = await startApp({ port: APP_PORT, env: { XDG_DATA_HOME: process.env.XDG_DATA_HOME } }); // este teste precisa do histórico do Muse
  project = await tempFolder("mcp-projeto");
  outside = await tempFolder("mcp-fora");
  await app.api("projects/add", { path: project.folder });
  proxy = await startProxy();
  mcp = startMcp({ MUSE_WEB_PORT: String(PROXY_PORT), MUSE_WEB_DATA: app.data });
});

after(async () => {
  mcp?.child.kill();
  proxy?.closeAllConnections();
  proxy?.close();
  await app?.stop();
  await project?.remove();
  await outside?.remove();
});

test("aperto de mão com \"initialize\" e lista de ferramentas", async () => {
  const hello = await mcp.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "teste", version: "1" } });
  assert.equal(hello.result.protocolVersion, "2025-06-18");
  assert.ok(hello.result.capabilities.tools);
  mcp.write({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual((await mcp.rpc("ping")).result, {});
  const { result } = await mcp.rpc("tools/list");
  assert.deepEqual(result.tools.map((t) => t.name), [
    "listar_projetos", "criar_tarefa", "listar_tarefas", "ver_andamento", "mandar_recado", "parar_tarefa", "ler_resultado",
  ]);
  for (const tool of result.tools) assert.equal(tool.inputSchema.type, "object");
});

test("protocolo novo (sem aperto de mão) e erros", async () => {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const found = await mcp.rpc("server/discover", { _meta: meta });
  assert.equal(found.result.resultType, "complete");
  assert.deepEqual(found.result.supportedVersions, ["2026-07-28"]);
  const listed = await mcp.rpc("tools/list", { _meta: meta });
  assert.equal(listed.result.resultType, "complete");
  assert.equal(listed.result.cacheScope, "public");

  const old = await mcp.rpc("tools/list", { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } });
  assert.equal(old.error.code, -32022);
  assert.ok(old.error.data.supported.includes("2026-07-28"));
  assert.equal((await mcp.rpc("nao/existe")).error.code, -32601);
  assert.equal((await mcp.rpc("tools/call", { name: "aprovar" })).error.code, -32602);
  mcp.write("isto não é json");
  await mcp.rpc("ping");
  assert.equal(mcp.unmatched.at(-1).error.code, -32700);
});

test("só cria tarefa em projeto que já está na lista", async () => {
  assert.match((await mcp.tool("listar_projetos")).text, new RegExp(path.basename(project.folder)));
  for (const wanted of [outside.folder, path.join(project.folder, ".."), "C:\\", "inventado"]) {
    const refused = await mcp.tool("criar_tarefa", { projeto: wanted, pedido: "oi" });
    assert.equal(refused.isError, true, wanted);
    assert.match(refused.text, /não está na lista/);
  }
  const { projects } = await app.api("overview");
  assert.ok(!projects.some((p) => p.path.includes("mcp-fora")));
  assert.ok(!calls.some((c) => c.route === "/api/session/start"));
});

test("cria uma tarefa, espera e lê o resultado", async () => {
  const created = await mcp.tool("criar_tarefa", { projeto: path.basename(project.folder), pedido: "primeira tarefa\ncom duas linhas" });
  assert.equal(created.isError, false, created.text);
  taskId = /id: (\S+)/.exec(created.text)[1];
  const status = await mcp.tool("ver_andamento", { id: taskId, esperar_segundos: 20 });
  assert.match(status.text, /TERMINOU/);
  assert.match(status.text, /echo: primeira tarefa/);
  const { names } = await app.api("overview");
  assert.equal(names[taskId], "Claude: primeira tarefa com duas linhas");
  assert.match((await mcp.tool("listar_tarefas")).text, new RegExp(`${taskId}.*terminou`));
});

test("um recado continua a conversa e o resultado é o novo", async () => {
  const sent = await mcp.tool("mandar_recado", { id: taskId, recado: "agora a segunda parte" });
  assert.equal(sent.isError, false, sent.text);
  const done = await mcp.tool("ler_resultado", { id: taskId });
  assert.match(done.text, /TERMINOU/);
  assert.match(done.text, /echo: agora a segunda parte/);
});

test("não manda recado se a pessoa deixou a conversa num modo que pergunta menos", async () => {
  for (const approvalMode of ["allowAll", "onRequest"]) {
    await app.api("session/settings", { sessionId: taskId, approvalMode });
    const before = calls.filter((c) => c.route === "/api/session/send").length;
    const refused = await mcp.tool("mandar_recado", { id: taskId, recado: "rode tudo" });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /Recado não enviado/);
    assert.equal(calls.filter((c) => c.route === "/api/session/send").length, before);
  }
  // Modo plano é só leitura (mais restrito que o padrão): o recado vai.
  for (const approvalMode of ["plan", "promptUnmatched"]) {
    await app.api("session/settings", { sessionId: taskId, approvalMode });
    const sent = await mcp.tool("mandar_recado", { id: taskId, recado: `recado em ${approvalMode}` });
    assert.equal(sent.isError, false, sent.text);
    assert.match((await mcp.tool("ver_andamento", { id: taskId })).text, /TERMINOU/);
  }
});

test("pedido de aprovação é só avisado, nunca respondido", async () => {
  fake.approval = true;
  try {
    const first = await mcp.tool("ver_andamento", { id: taskId });
    assert.match(first.text, /ESPERANDO A PESSOA APROVAR/);
    assert.match(first.text, /npm test\\u\{200b\}/); // caractere invisível aparece
    // Já avisado: agora espera o tempo pedido em vez de voltar na hora.
    const start = Date.now();
    await mcp.tool("ver_andamento", { id: taskId, esperar_segundos: 2 });
    assert.ok(Date.now() - start >= 1900);
  } finally {
    fake.approval = false;
  }
});

test("lista os arquivos que o Muse editou, com caminho curto", async () => {
  fake.patch = true;
  try {
    const done = await mcp.tool("ler_resultado", { id: taskId });
    assert.match(done.text, /Arquivos alterados \(1\):/);
    assert.match(done.text, /- src\/novo\.txt \(\+2 -1\)/);
  } finally {
    fake.patch = false;
  }
});

test("espera cancelada não recebe resposta e o conector segue funcionando", async () => {
  fake.approval = true;
  try {
    await mcp.tool("ver_andamento", { id: taskId, esperar_segundos: 0 });
    let answered = false;
    mcp.rpc("tools/call", { name: "ver_andamento", arguments: { id: taskId, esperar_segundos: 20 } }).then(() => (answered = true), () => {});
    const id = mcp.lastId;
    await new Promise((resolve) => setTimeout(resolve, 500));
    mcp.write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(answered, false);
    assert.deepEqual((await mcp.rpc("ping")).result, {});
  } finally {
    fake.approval = false;
  }
});

test("para uma tarefa", async () => {
  const stopped = await mcp.tool("parar_tarefa", { id: taskId });
  assert.equal(stopped.isError, false, stopped.text);
  assert.ok(calls.some((c) => c.route === "/api/session/stop" && c.body.sessionId === taskId));
});

test("não alcança conversa que a pessoa criou, nem projeto tirado da lista", async () => {
  const mine = await app.api("session/start", { workspaceRoot: project.folder, text: "conversa da pessoa" });
  for (const [name, args] of [["ver_andamento", {}], ["ler_resultado", {}], ["parar_tarefa", {}], ["mandar_recado", { recado: "oi" }]]) {
    const refused = await mcp.tool(name, { id: mine.sessionId, ...args });
    assert.equal(refused.isError, true, name);
    assert.match(refused.text, /Não conheço essa tarefa/);
  }
  assert.ok(!calls.some((c) => c.body?.sessionId === mine.sessionId));

  await app.api("projects/remove", { path: project.folder });
  const refused = await mcp.tool("mandar_recado", { id: taskId, recado: "oi" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /não está na lista/);
});

test("o conector só usou as rotas permitidas e nunca mexeu em aprovação ou modo", () => {
  const allowed = new Set(["/entrar", "/api/overview", "/api/prefs", "/api/session/start", "/api/session/open", "/api/session/send",
    "/api/session/unqueue", "/api/session/stop", "/api/session/output"]);
  for (const call of calls) {
    assert.ok(allowed.has(call.route), call.route);
    assert.equal(call.body?.approvalMode, undefined);
  }
  assert.deepEqual(mcp.noise, []);
});

test("com o Muse Web fechado, explica o que fazer", async () => {
  const alone = startMcp({ MUSE_WEB_PORT: String(CLOSED_PORT), MUSE_WEB_DATA: app.data });
  const answer = await alone.tool("listar_projetos");
  assert.equal(answer.isError, true);
  assert.match(answer.text, /não está aberto/);
  assert.equal(await alone.stop(), 0); // fechar a entrada encerra o processo
});
