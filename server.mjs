// Servidor local do Muse Web: entrega a interface e repassa os comandos ao Muse Code.
// Escuta só em 127.0.0.1. Ver "Segurança" no README antes de mudar isso.
import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import path from "node:path";
import { MuseHub, UserError } from "./muse.mjs";
import { browse, listProjects, rememberProject, addProject, forgetProject, resolveFolder, loadPrefs, setPref, createNoFolder, discardNoFolder, markNoFolders } from "./projects.mjs";
import { inspect, searchFiles } from "./workspace.mjs";
import { transcribe } from "./voice.mjs";
import { entryUrl, isMine, proof, readKey, same, validTicket } from "./chave.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1";
const FIRST_PORT = Number(process.env.PORT) || 4317;
const MAX_BODY = 1024 * 1024;
const MAX_MESSAGE = 40 * 1024 * 1024; // mensagens podem levar imagens
const MAX_AUDIO = 8 * 1024 * 1024;

const JS = "text/javascript; charset=utf-8";
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", JS],
  "/extensoes.js": ["extensoes.js", JS],
  "/base.js": ["base.js", JS],
  "/composer.js": ["composer.js", JS],
  "/panel.js": ["panel.js", JS],
  "/transcript.js": ["transcript.js", JS],
  "/markdown.js": ["markdown.js", JS],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/conversa.css": ["conversa.css", "text/css; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    // 'unsafe-inline' só em estilo: o terminal cria os próprios. frame-src: pré-visualizar o site em desenvolvimento.
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Muse-Web": "1",
};

const hub = new MuseHub();
const token = randomBytes(32).toString("hex");
const key = readKey();
const streams = new Set();
let port = FIRST_PORT;

hub.onMessage((message) => {
  const frame = `data: ${JSON.stringify(message)}\n\n`;
  for (const res of streams) res.write(frame);
});

const cookieName = () => `muse_web_${port}`;

// Outro site aberto no navegador não pode falar com este servidor:
// Host fixo barra DNS rebinding, Origin e cookie SameSite barram requisições cruzadas.
function hostAllowed(req) {
  return req.headers.host === `${HOST}:${port}` || req.headers.host === `localhost:${port}`;
}

function apiAllowed(req) {
  const { origin } = req.headers;
  if (origin !== undefined && origin !== `http://${req.headers.host}`) return false;
  // Outra porta em 127.0.0.1 leva o mesmo cookie: o navegador diz de onde veio o pedido.
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const cookies = (req.headers.cookie ?? "").split(";").map((c) => c.trim());
  const mine = cookies.find((c) => c.startsWith(`${cookieName()}=`));
  return same(mine?.slice(cookieName().length + 1), token);
}

async function readBody(req, type, limit) {
  if (!(req.headers["content-type"] ?? "").startsWith(type)) {
    throw new UserError("Formato de requisição inválido.", 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new UserError(`Grande demais (limite de ${Math.round(limit / 1048576)} MB).`, 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit) {
  const raw = await readBody(req, "application/json", limit);
  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new UserError("Formato de requisição inválido.", 400);
  }
  if (body === null || typeof body !== "object") throw new UserError("Formato de requisição inválido.", 400);
  return body;
}

function sendJson(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function overview() {
  const sessions = await hub.listSessions();
  const prefs = await loadPrefs();
  for (const session of sessions) session.title = prefs.names[session.sessionId] ?? session.title;
  const noFolders = await markNoFolders(sessions);
  return { ...hub.info(), sessions, noFolders, projects: await listProjects(sessions), ...prefs };
}

/** A pasta de uma conversa aberta, ou uma que já está na lista de projetos. Nunca um caminho qualquer. */
async function rootFor(query) {
  const sessionId = query.get("sessionId");
  if (sessionId) return hub.workspaceOf(sessionId);
  const wanted = query.get("project");
  const projects = await listProjects(await hub.listSessions());
  const project = projects.find((p) => p.path === wanted && p.exists);
  if (!project) throw new UserError("Projeto desconhecido.", 404);
  return project.path;
}

const routes = {
  "GET /api/overview": () => overview(),
  "GET /api/models": () => hub.listModels(),
  "GET /api/usage": () => hub.usage(),
  "GET /api/browse": (_, query) => browse(query.get("path") ?? ""),
  "GET /api/workspace": async (_, query) => inspect(await rootFor(query)),
  "GET /api/files": async (_, query) => ({ files: await searchFiles(await rootFor(query), query.get("q") ?? "") }),
  "GET /api/skills": (_, query) => hub.skills(query.get("sessionId")),
  "POST /api/prefs": ({ sessionId, pinned, archived, name }) => setPref(sessionId, { pinned, archived, name }),
  "POST /api/projects/add": async ({ path: folder }) => ({ path: await addProject(folder) }),
  "POST /api/projects/remove": async ({ path: folder }) => {
    await forgetProject(folder);
    return {};
  },
  "POST /api/session/start": async ({ workspaceRoot, noFolder, modelId, effort, approvalMode, text, images, skill }) => {
    // Sem pasta: a pasta da conversa só nasce junto com a primeira mensagem.
    if (noFolder && !(String(text ?? "").trim() || images?.length || skill)) throw new UserError("Escreva uma mensagem antes de enviar.");
    const root = noFolder ? await createNoFolder() : await resolveFolder(workspaceRoot);
    const view = await hub.start({ workspaceRoot: root, modelId, effort, approvalMode }).catch(async (error) => {
      if (noFolder) await discardNoFolder(root);
      throw error;
    });
    if (!noFolder) await rememberProject(root);
    if (text || images?.length || skill) await hub.send(view.sessionId, { text, images, skill });
    return hub.view(view.sessionId);
  },
  "POST /api/session/open": ({ sessionId }) => hub.open(sessionId),
  "POST /api/session/send": ({ sessionId, ...message }) => hub.send(sessionId, message),
  "POST /api/session/unqueue": ({ sessionId, turnId }) => hub.unqueue(sessionId, turnId),
  "POST /api/session/stop": ({ sessionId }) => hub.stop(sessionId),
  "POST /api/session/compact": ({ sessionId }) => hub.compact(sessionId),
  "POST /api/session/suggest": ({ sessionId }) => hub.suggest(sessionId),
  "POST /api/session/approve": (body) => hub.approve(body),
  "POST /api/session/answer": (body) => hub.answer(body),
  "POST /api/session/settings": (body) => hub.settings(body),
  "POST /api/session/output": (body) => hub.output(body),
};

const LARGE = new Set(["POST /api/session/start", "POST /api/session/send"]);

// ---------- recursos ----------
// Cada arquivo em recursos/ acrescenta rotas ao servidor. Ver docs/recursos.md.

const RECURSOS = path.join(HERE, "recursos");
const raw = {}; // rotas que respondem sozinhas (fluxos contínuos)
const internal = {}; // para um programa deste computador com segredo próprio; o navegador não entra
const features = [];

/** Abre um fluxo SSE. `send` manda um objeto; `onClose` avisa quando o navegador desliga. */
function sse(res) {
  res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream", Connection: "keep-alive" });
  res.write("retry: 1500\n\n");
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  res.on("close", () => clearInterval(ping));
  return {
    send: (data) => res.write(`data: ${JSON.stringify(data)}\n\n`),
    onClose: (listener) => res.on("close", listener),
    end: () => res.end(),
  };
}

const context = {
  hub,
  UserError,
  rootFor,
  sse,
  data: process.env.MUSE_WEB_DATA || path.join(homedir(), ".muse-web"),
  url: () => `http://${HOST}:${port}`,
  emit: (message) => hub.emit(message),
  /** Chama uma rota do programa por dentro, para um recurso aproveitar o que outro já confere. */
  route: (name, body, query = new URLSearchParams()) => routes[name](body, query),
};

for (const file of (await readdir(RECURSOS).catch(() => [])).filter((name) => name.endsWith(".mjs")).sort()) {
  try {
    const module = await import(pathToFileURL(path.join(RECURSOS, file)));
    const feature = await module.default(context);
    for (const [key, handler] of Object.entries(feature.routes ?? {})) {
      if (Object.hasOwn(routes, key)) throw new Error(`rota repetida: ${key}`);
      routes[key] = handler;
    }
    Object.assign(raw, feature.raw);
    Object.assign(internal, feature.internal);
    Object.assign(STATIC, feature.static);
    for (const key of feature.large ?? []) LARGE.add(key);
    features.push(feature);
  } catch (error) {
    console.error(`O recurso ${file} não carregou:`, error.message);
  }
}

/** Arquivos da interface de cada recurso, para o navegador saber o que carregar. */
routes["GET /api/recursos"] = async () => {
  const names = await readdir(path.join(HERE, "public", "recursos")).catch(() => []);
  return {
    recursos: names.filter((n) => n.endsWith(".js")).sort().map((n) => ({ name: n.slice(0, -3), css: names.includes(`${n.slice(0, -3)}.css`) })),
  };
};

async function handle(req, res) {
  if (!hostAllowed(req)) return sendJson(res, 403, { error: "Endereço não permitido." });
  const url = new URL(req.url, `http://${HOST}:${port}`);

  // Abrir a página não dá acesso: o cookie só sai para quem chega com uma ficha feita com a chave.
  if (req.method === "GET" && url.pathname === "/entrar") {
    const headers = { ...SECURITY_HEADERS, Location: "/" };
    if (validTicket(key, port, url.searchParams.get("ficha"))) {
      headers["Set-Cookie"] = `${cookieName()}=${token}; HttpOnly; SameSite=Strict; Path=/`;
    }
    res.writeHead(303, headers);
    return res.end();
  }
  if (req.method === "HEAD" && url.pathname === "/") {
    const answer = proof(key, port, url.searchParams.get("prova"));
    res.writeHead(200, { ...SECURITY_HEADERS, ...(answer && { "X-Muse-Prova": answer }) });
    return res.end();
  }

  const extra = /^\/recursos\/([a-z0-9-]+)\.(js|css)$/.exec(url.pathname);
  if (req.method === "GET" && (Object.hasOwn(STATIC, url.pathname) || extra)) {
    const [file, type] = extra
      ? [`recursos/${extra[1]}.${extra[2]}`, extra[2] === "js" ? JS : "text/css; charset=utf-8"]
      : STATIC[url.pathname];
    const headers = { ...SECURITY_HEADERS, "Content-Type": type };
    // Caminho completo vale para arquivos que um recurso serve de outra pasta (bibliotecas em node_modules).
    const body = await readFile(path.resolve(HERE, "public", file)).catch(() => null);
    if (!body) return sendJson(res, 404, { error: "Página não encontrada." });
    res.writeHead(200, headers);
    return res.end(body);
  }

  if (!url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "Página não encontrada." });
  // O conector do próprio programa (recursos/programa.mjs) não tem o cookie: a rota confere o segredo dele.
  // Pedido que o navegador mandou (com Origin ou Sec-Fetch-Site) não passa por aqui.
  if (req.method === "POST" && Object.hasOwn(internal, url.pathname)) {
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) {
      return sendJson(res, 403, { error: "Endereço não permitido." });
    }
    return sendJson(res, 200, await internal[url.pathname](await readJson(req, MAX_BODY), req.headers.authorization));
  }
  if (!apiAllowed(req)) return sendJson(res, 403, { error: "Esta página não tem acesso à Musa. Feche e abra pelo atalho." });

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream", Connection: "keep-alive" });
    res.write("retry: 1500\n\n");
    streams.add(res);
    res.on("close", () => streams.delete(res));
    return;
  }

  const route = `${req.method} ${url.pathname}`;
  if (route === "POST /api/voice") return sendJson(res, 200, await transcribe(await readBody(req, "audio/wav", MAX_AUDIO)));
  if (Object.hasOwn(raw, route)) return raw[route](req, res, url.searchParams);
  if (!Object.hasOwn(routes, route)) return sendJson(res, 404, { error: "Rota não encontrada." });
  const body = req.method === "POST" ? await readJson(req, LARGE.has(route) ? MAX_MESSAGE : MAX_BODY) : undefined;
  sendJson(res, 200, (await routes[route](body, url.searchParams)) ?? {});
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    const known = error instanceof UserError;
    if (!known) console.error(error);
    if (res.headersSent) return res.destroy();
    sendJson(res, known ? error.status : 500, { error: hub.explain(error) });
  });
});

const heartbeat = setInterval(() => {
  for (const res of streams) res.write(": ping\n\n");
}, 25_000);

/** No Windows abre em janela própria, sem barra de endereço, como um programa. */
function openBrowser(url) {
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter(Boolean)
    .map((dir) => path.join(dir, "Microsoft", "Edge", "Application", "msedge.exe"))
    .find((file) => existsSync(file));
  const [cmd, args] =
    process.platform === "win32"
      ? edge && !process.env.MUSE_WEB_TAB
        ? [edge, [`--app=${url}`]]
        : ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

server.on("error", async (error) => {
  // Já aberto por esta pessoa: só mostra. O de outra conta não responde à prova, e usamos outra porta.
  if (error.code === "EADDRINUSE" && (await isMine(key, port))) {
    console.log("A Musa já está aberta.");
    process.send?.({ type: "ja-aberto" });
    if (!process.argv.includes("--no-open")) openBrowser(entryUrl(key, port));
    await new Promise((resolve) => setTimeout(resolve, 500));
    process.exit(0);
  }
  if (error.code === "EADDRINUSE" && !process.env.PORT && port < FIRST_PORT + 10) {
    port += 1;
    return server.listen(port, HOST);
  }
  console.error(`Não consegui abrir a porta ${port}: ${error.message}`);
  process.exit(1);
});

server.on("listening", () => {
  const url = `http://${HOST}:${port}`;
  console.log(`Musa em ${url}  (Ctrl+C para encerrar)`);
  process.send?.({ type: "pronto", url, entrada: entryUrl(key, port) });
  if (!process.send) console.log(`Se a janela não abrir, entre por aqui (vale por 2 minutos): ${entryUrl(key, port)}`);
  if (!process.argv.includes("--no-open")) openBrowser(entryUrl(key, port));
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(heartbeat);
  for (const res of streams) res.end();
  server.close();
  await Promise.allSettled(features.map((feature) => feature.close?.()));
  await hub.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
// Aberto pelo programa (programa/): se ele fechar ou falhar, o canal cai e o servidor encerra junto.
if (process.send) process.on("disconnect", shutdown);

server.listen(port, HOST);
