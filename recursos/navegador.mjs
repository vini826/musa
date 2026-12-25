// Painel "Navegador": confere os sites que rodam neste computador e mostra os .html da pasta do projeto.
//
// Os arquivos .html saem de um servidor à parte (uma porta por pasta), sem cookie e sem nenhuma rota do
// Muse Web: o que a página fizer fica nessa outra origem.
import { createServer, request } from "node:http";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

/** Portas que os programas de fazer site costumam usar. */
const COMMON_PORTS = [
  3000, 3001, 3002, 3003, 4000, 4173, 4200, 4321, 5000, 5173, 5174, 5175, 5500, 6006,
  8000, 8001, 8080, 8081, 8787, 8888, 9000, 1234, 1313, 1420,
];
const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);
const MAX_FOLDERS = 4; // servidores de arquivo abertos ao mesmo tempo
const MAX_PAGES = 40;
const MAX_ENTRIES = 4000;

// Só o que uma página usa. Chaves, bancos de dados e afins não saem por aqui.
const TYPES = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8", webmanifest: "application/manifest+json", xml: "application/xml",
  txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", svg: "image/svg+xml", png: "image/png",
  jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp4: "video/mp4", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", pdf: "application/pdf", wasm: "application/wasm",
};

/** Uma pergunta HTTP a um programa deste computador. `null`: ninguém atendeu. */
function ask(host, port, pathname, timeout) {
  return new Promise((resolve) => {
    let connected = false;
    let settled = false;
    let timer;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
      req.destroy();
    };
    const req = request({ host, port, path: pathname, headers: { Host: `localhost:${port}`, Accept: "text/html" }, agent: false }, (res) => {
      let body = "";
      const done = () => finish({ status: res.statusCode, headers: res.headers, body });
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
        if (body.length > 16_384) done();
      });
      res.on("end", done);
      res.on("error", done);
      clearTimeout(timer);
      timer = setTimeout(done, 600); // páginas que nunca terminam de chegar
    });
    req.on("socket", (socket) => socket.once("connect", () => { connected = true; }));
    req.on("error", () => finish(null));
    // Aceitou a conexão e demorou (primeira montagem do site): existe, só está lento.
    timer = setTimeout(() => finish(connected ? { status: 0, headers: {}, body: "" } : null), timeout);
    req.end();
  });
}

/** Tenta os endereços ao mesmo tempo e fica com o primeiro que atender. */
function probe(port, pathname, timeout, hosts = ["127.0.0.1", "::1"]) {
  return Promise.any(hosts.map(async (host) => {
    const answer = await ask(host, port, pathname, timeout);
    if (!answer) throw new Error("sem resposta");
    return answer;
  })).catch(() => null);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'" };
const titleOf = (html) => (/<title[^>]*>([^<]{0,120})/i.exec(html)?.[1] ?? "")
  .replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, name) => ENTITIES[name]).replace(/\s+/g, " ").trim();

/** O site proíbe aparecer dentro de outra página? */
function refusesFrame(headers) {
  if (headers["x-frame-options"]) return true;
  const rule = /frame-ancestors([^;,]*)/i.exec(headers["content-security-policy"] ?? "")?.[1];
  if (rule === undefined) return false;
  return !rule.trim().split(/\s+/).some((source) => source === "*" || /localhost|127\.0\.0\.1|^http:$/.test(source));
}

export default function (context) {
  const { UserError } = context;
  const previews = new Map(); // pasta -> { port, servers }
  const musePort = () => Number(new URL(context.url()).port);

  /** Aceita "5173", "localhost:5173/rota" ou o endereço completo, sempre deste computador. */
  function parseAddress(text) {
    let value = String(text ?? "").trim();
    if (!value) throw new UserError("Escreva um endereço, como localhost:3000.", 400);
    if (/^:?\d{2,5}(\/|$)/.test(value)) value = `localhost:${value.replace(/^:/, "")}`;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new UserError("Não entendi esse endereço. Exemplo: localhost:3000", 400);
    }
    if (url.protocol === "https:") throw new UserError("Aqui só abrem endereços que começam com http://. Para https, use o seu navegador.", 400);
    if (url.protocol !== "http:" || url.username || url.password || !LOCAL_NAMES.has(url.hostname)) {
      throw new UserError("Este navegador só abre sites deste computador (localhost ou 127.0.0.1). Para os outros, use o seu navegador.", 400);
    }
    const port = Number(url.port || 80);
    if (port === musePort()) throw new UserError("Esse é o endereço da própria Musa, que não pode ser aberto aqui dentro.", 400);
    return { port, path: `${url.pathname}${url.search}${url.hash}` };
  }

  async function check(query) {
    const { port, path: pathname } = parseAddress(query.get("address"));
    const hosts = query.get("via") === "127.0.0.1" ? ["127.0.0.1"] : undefined;
    const answer = await probe(port, pathname.split("#")[0], 8000, hosts);
    if (answer?.headers["x-muse-web"]) throw new UserError("Esse é o endereço de outra Musa (ou Muse Web), que não pode ser aberto aqui dentro.", 400);
    return {
      port, path: pathname,
      up: Boolean(answer),
      blocked: Boolean(answer) && refusesFrame(answer.headers),
      // Servidores simples (o do Python, por exemplo) deixam o navegador guardar a página velha.
      cacheable: Boolean(answer?.status) && !/no-store|no-cache|max-age=0/i.test(answer.headers["cache-control"] ?? ""),
    };
  }

  async function ports(query) {
    const extra = (query.get("extra") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536).slice(0, 20);
    const own = new Set([musePort(), ...[...previews.values()].map((p) => p.port)]);
    const wanted = [...new Set([...extra, ...COMMON_PORTS])].filter((port) => !own.has(port));
    const found = await Promise.all(wanted.map(async (port) => {
      const answer = await probe(port, "/", 1500);
      if (!answer || answer.headers["x-muse-web"]) return null;
      const page = /text\/html/i.test(answer.headers["content-type"] ?? "") || (answer.status >= 300 && answer.status < 400);
      if (!page && !extra.includes(port)) return null;
      return { port, title: titleOf(answer.body), mentioned: extra.includes(port) };
    }));
    return { ports: found.filter(Boolean) };
  }

  // ---------- arquivos .html da pasta ----------

  const rootOf = async (query) => realpath(await context.rootFor(query));

  async function pages(query) {
    const root = await rootOf(query);
    const files = [];
    const queue = [{ dir: "", depth: 0 }];
    let seen = 0;
    while (queue.length && files.length < MAX_PAGES && seen < MAX_ENTRIES) {
      const { dir, depth } = queue.shift();
      const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
      seen += entries.length;
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const name = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory() && depth < 4) queue.push({ dir: name, depth: depth + 1 });
        else if (entry.isFile() && /\.html?$/i.test(entry.name) && files.length < MAX_PAGES) files.push(name);
      }
    }
    return { files };
  }

  /** O arquivo pedido, só se estiver de verdade dentro da pasta e não for escondido. */
  async function inside(root, segments) {
    const bad = (part) => part.startsWith(".") || /[\\/:*?"<>|\u0000-\u001f]/.test(part) || /[. ]$/.test(part)
      || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part);
    if (segments.some(bad)) return null;
    const file = await realpath(path.join(root, ...segments)).catch(() => null);
    if (!file) return null;
    // Um atalho (link) dentro da pasta pode apontar para fora dela: vale o caminho de verdade.
    const relative = path.relative(root, file);
    if (path.isAbsolute(relative) || relative.split(path.sep).some((part) => part.startsWith("."))) return null;
    return { file, info: await stat(file) };
  }

  async function serve(root, port, req, res) {
    const museAt = `http://127.0.0.1:${musePort()} http://localhost:${musePort()}`;
    const headers = {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin", // outro site não consegue puxar arquivos daqui
      "Content-Security-Policy": `frame-ancestors 'self' ${museAt}`, // só o Muse Web mostra dentro dele
    };
    const fail = (status, text) => {
      res.writeHead(status, { ...headers, "Content-Type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    const { host } = req.headers;
    if (host !== `localhost:${port()}` && host !== `127.0.0.1:${port()}`) return fail(403, "Endereço não permitido.");
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Só leitura.");
    if (req.headers["service-worker"]) return fail(403, "Não disponível na pré-visualização.");

    const raw = req.url.split("?")[0];
    let segments;
    try {
      segments = raw.split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return fail(400, "Endereço inválido.");
    }
    let found = await inside(root, segments);
    if (found?.info.isDirectory()) {
      if (!raw.endsWith("/")) {
        res.writeHead(301, { ...headers, Location: `/${segments.map(encodeURIComponent).join("/")}/` });
        return res.end();
      }
      found = await inside(root, [...segments, "index.html"]);
    }
    const type = found?.info.isFile() ? TYPES[path.extname(found.file).slice(1).toLowerCase()] : undefined;
    if (!type) return fail(404, "Arquivo não encontrado nesta pasta.");
    res.writeHead(200, { ...headers, "Content-Type": type, "Content-Length": found.info.size });
    if (req.method === "HEAD") return res.end();
    createReadStream(found.file).on("error", () => res.destroy()).pipe(res);
  }

  const listen = (server, port, host) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server.address().port));
  });

  const stop = ({ servers }) => Promise.all(servers.map((server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));

  async function openPreview(root) {
    let port = 0;
    const handler = (req, res) => serve(root, () => port, req, res).catch(() => res.destroy());
    const main = createServer(handler);
    // Os testes fixam a porta; no uso normal o Windows escolhe uma livre.
    const first = Number(process.env.MUSE_WEB_PREVIEW_PORT) || 0;
    for (let i = 0; !port; i += 1) {
      try {
        port = await listen(main, first && first + i, "127.0.0.1");
      } catch (error) {
        if (error.code !== "EADDRINUSE" || i >= MAX_FOLDERS) throw error;
      }
    }
    const servers = [main];
    // "localhost" também pode virar ::1; sem isto o navegador demora a achar o endereço certo.
    const second = createServer(handler);
    await listen(second, port, "::1").then(() => servers.push(second), () => {});
    return { port, servers };
  }

  let queue = Promise.resolve();
  /** Um de cada vez: dois cliques seguidos não podem abrir dois servidores para a mesma pasta. */
  function previewFor(root) {
    const next = queue.then(async () => {
      let preview = previews.get(root);
      if (preview) previews.delete(root); // volta para o fim da fila de descarte
      else {
        if (previews.size >= MAX_FOLDERS) {
          const [oldest, old] = previews.entries().next().value;
          previews.delete(oldest);
          await stop(old);
        }
        preview = await openPreview(root);
      }
      previews.set(root, preview);
      return preview;
    });
    queue = next.catch(() => {});
    return next;
  }

  async function openFile({ sessionId, project, file }) {
    const query = new URLSearchParams(Object.entries({ sessionId, project }).filter(([, value]) => value));
    const root = await rootOf(query);
    const segments = String(file ?? "").split(/[\\/]/).filter(Boolean);
    const found = segments.length ? await inside(root, segments) : null;
    if (!found?.info.isFile() || !/\.html?$/i.test(found.file)) throw new UserError("Não achei esse arquivo .html na pasta do projeto.", 404);
    const { port } = await previewFor(root);
    return { port, path: `/${segments.map(encodeURIComponent).join("/")}` };
  }

  return {
    routes: {
      "GET /api/navegador/conferir": (_, query) => check(query),
      "GET /api/navegador/portas": (_, query) => ports(query),
      "GET /api/navegador/paginas": (_, query) => pages(query),
      "POST /api/navegador/arquivo": (body) => openFile(body),
    },
    close: () => Promise.all([...previews.values()].map(stop)),
  };
}
