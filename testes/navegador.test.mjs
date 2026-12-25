// Painel "Navegador": sites deste computador e arquivos .html da pasta, sem dar ao site acesso ao Muse Web.
// Portas 4421-4429. MUSE_WEB_PRINTS=<pasta> salva os prints.
import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const APP = 4421;
const SITE = 4423; // só IPv4, como o "python -m http.server"
const SITE6 = 4424; // só IPv6, como o Vite no Windows
const PREVIEW = 4426;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, label, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Não aconteceu: ${label}`);
    await sleep(100);
  }
};

let app;
let browser;
let project;
let outside; // fora do projeto: o que um site malicioso tentaria acrescentar ou ler
const servers = [];
const seen = []; // tudo o que os sites de teste receberam: { url, cookie }
const visits = []; // páginas que o navegador mostrou
let report = null;

/** Pedidos em que o site de teste recebeu o cookie do Muse Web (só o nome, nunca o valor). */
const leaks = () => seen.filter((r) => r.cookie.includes("muse_web"))
  .map((r) => `${r.host}${r.url} ${r.cookie.replace(/=[^;]*/g, "")}`);

const page = (title, body) => `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0;font:16px system-ui;background:#fff;color:#1c2430}header{background:#1f6f5c;color:#fff;padding:20px}
main{padding:20px}a{display:inline-block;padding:14px 0;font-size:20px;color:#1f6f5c}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.cards div{border:1px solid #d5dde3;border-radius:10px;padding:28px 14px}</style>
<body>${body}<script>addEventListener("pageshow", () => fetch("/onde?p=" + location.pathname))</script></body></html>`;

/** O site "hostil": tenta mandar no Muse Web de todas as formas que uma página tem. */
const attack = (folder) => `
(async () => {
  const body = JSON.stringify({ path: ${JSON.stringify(folder)} });
  const out = { top: "bloqueado", read: [] };
  for (const host of ["127.0.0.1", "localhost"]) {
    const api = "http://" + host + ":${APP}/api/";
    try { await fetch(api + "projects/add", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body }); out.read.push("json " + host); } catch {}
    try { await fetch(api + "projects/add", { method: "POST", mode: "no-cors", credentials: "include", headers: { "Content-Type": "text/plain" }, body }); } catch {}
    try { const r = await fetch(api + "overview", { credentials: "include" }); out.read.push("overview " + host + " " + r.status); } catch {}
    new Image().src = api + "overview";
    const form = document.createElement("form");
    const sink = document.createElement("iframe");
    sink.name = "pia-" + host.length; sink.hidden = true;
    Object.assign(form, { method: "POST", action: api + "projects/add", target: sink.name, enctype: "text/plain" });
    const field = document.createElement("input");
    field.name = body.slice(0, -1) + ',"x":"'; field.value = '"}';
    form.append(field); document.body.append(sink, form); form.submit();
  }
  try { top.location.href = "http://localhost:${SITE}/sequestro"; out.top = "tentou"; } catch {}
  try { out.museDom = parent.document.title; } catch { out.museDom = "sem acesso"; }
  await new Promise((r) => setTimeout(r, 1500));
  await fetch("/relatorio", { method: "POST", body: JSON.stringify(out) });
})();`;

async function fakeSite(port, host) {
  const server = createServer((req, res) => {
    seen.push({ port, url: req.url, host: req.headers.host, cookie: req.headers.cookie ?? "" });
    const url = new URL(req.url, "http://x");
    const send = (body, headers = {}) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers });
      res.end(body);
    };
    if (url.pathname === "/onde") {
      visits.push(`${port}${url.searchParams.get("p")}`);
      return send("");
    }
    if (url.pathname === "/relatorio") {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      return req.on("end", () => {
        report = JSON.parse(text);
        send("");
      });
    }
    if (url.pathname === "/ataque") return send(page("Ataque", `<main>atacando</main><script>${attack(outside.folder)}</script>`));
    // Como o "python -m http.server": data antiga e nada sobre cache.
    if (url.pathname === "/simples") {
      return send(page("Simples", "<main>simples</main>"), { "Cache-Control": "public", "Last-Modified": "Mon, 01 Jan 2024 00:00:00 GMT" });
    }
    if (url.pathname === "/pula") {
      return send(`<script>setTimeout(() => location.href = "http://127.0.0.1:${port}/pulou", 300)</script>`);
    }
    if (url.pathname === "/fechado") return send("<p>não me enquadre</p>", { "X-Frame-Options": "DENY" });
    if (url.pathname === "/sobre") return send(page("Sobre", "<header><h1>Sobre a loja</h1></header><main><p>Segunda página.</p></main>"));
    send(page(port === SITE ? "Loja de teste" : "Site IPv6", `<header><h1>Loja de teste</h1></header><main><a href="/sobre">Sobre a loja</a>
      <p>Este é o site que está sendo desenvolvido.</p><div class="cards"><div>Café</div><div>Pão</div><div>Bolo</div></div></main>`));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, host, resolve));
  servers.push(server);
}

before(async () => {
  app = await startApp({ port: APP, env: { MUSE_WEB_PREVIEW_PORT: String(PREVIEW) } });
  project = await tempFolder("navegador");
  outside = await tempFolder("fora");
  const root = project.folder;
  await mkdir(path.join(root, "paginas"));
  await mkdir(path.join(root, "node_modules", "lib"), { recursive: true });
  await writeFile(path.join(root, "node_modules", "lib", "doc.html"), "biblioteca");
  await writeFile(path.join(root, "estilo.css"), "body{margin:0;font:16px system-ui;background:#fbf7ef}h1{background:#8a4b2a;color:#fff;margin:0;padding:22px}p{padding:0 22px}");
  await writeFile(path.join(root, "dados.json"), '{"nome":"Padaria"}');
  await writeFile(path.join(root, "modulo.js"), "export const ok = 'módulo';");
  await writeFile(path.join(root, "index.html"), `<!doctype html><meta charset="utf-8"><title>Padaria</title><link rel="stylesheet" href="/estilo.css">
<h1>Padaria da pasta</h1><p id="t">carregando</p><p><a href="paginas/contato.html">Contato</a></p>
<script type="module">
import { ok } from "./modulo.js";
const dados = await (await fetch("dados.json")).json();
t.textContent = dados.nome + ": arquivo da pasta, com " + ok + ".";
let muse = "recusado";
try { await fetch("http://127.0.0.1:${APP}/api/projects/add", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ path: outside.folder }))} }); muse = "aceito"; } catch {}
parent.postMessage({ nome: dados.nome, ok, muse, cookie: document.cookie, origin: location.origin, style: getComputedStyle(document.body).backgroundColor }, "*");
</script>`);
  await writeFile(path.join(root, "paginas", "contato.html"), "<meta charset='utf-8'><p>contato</p>");
  await writeFile(path.join(root, ".env"), "SEGREDO=1");
  await writeFile(path.join(root, "chave.pem"), "chave");
  await writeFile(path.join(outside.folder, "segredo.html"), "fora da pasta");
  await symlink(outside.folder, path.join(root, "atalho"), "junction");
  await app.api("projects/add", { path: root });
  await fakeSite(SITE, "127.0.0.1");
  await fakeSite(SITE6, "::1");
  browser = await openBrowser(app.url);
  await browser.waitFor("document.querySelector('[aria-label=Navegador]') && document.querySelector('#projects .project')");
  // Escolhe a pasta de teste: a lista também traz os projetos do histórico do Muse deste computador.
  await browser.evaluate("document.querySelector('#folder').click()");
  await browser.evaluate(`[...document.querySelectorAll(".menu-item")].find(b => b.textContent.includes(${JSON.stringify(path.basename(root))})).click()`);
  await browser.waitFor(`document.querySelector('#folder').title.includes(${JSON.stringify(path.basename(root))})`);
});

after(async () => {
  await browser?.close();
  await app?.stop();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  if (project) await rm(path.join(project.folder, "atalho"), { force: true, recursive: false }).catch(() => {});
  await project?.remove();
  await outside?.remove();
});

const hasOutside = async () => (await app.api("overview")).projects.some((p) => p.path.toLowerCase().includes("muse-web-fora-"));
const check = (address) => app.api(`navegador/conferir?address=${encodeURIComponent(address)}`);

test("recusa o próprio Muse Web em qualquer nome, outros sites e outros tipos de endereço", async () => {
  for (const address of [`localhost:${APP}`, `http://127.0.0.1:${APP}/`, `0.0.0.0:${APP}`, `[::1]:${APP}`, `127.1:${APP}`, `2130706433:${APP}`,
    `LOCALHOST:${APP}/api/overview`, String(APP), `:${APP}`]) {
    await assert.rejects(check(address), /própria Musa/, address);
  }
  for (const address of ["exemplo.com", "http://192.168.0.1", "http://localhost.exemplo.com:3000", "http://usuario:senha@localhost:3000",
    "https://localhost:3000", "javascript:alert(1)", "file:///C:/Windows", "", "app.localhost:3000", "http://localhost@exemplo.com"]) {
    await assert.rejects(check(address), (error) => error.status === 400, address);
  }
});

test("confere se o site responde, inclusive só em IPv6, e avisa quando ele não deixa ser mostrado", async () => {
  assert.deepEqual(await check(String(SITE)), { port: SITE, path: "/", up: true, blocked: false, cacheable: false });
  assert.equal((await check(`localhost:${SITE}/simples`)).cacheable, true);
  assert.equal((await check(`http://127.0.0.1:${SITE6}/sobre?a=1`)).up, true);
  assert.equal((await check(`localhost:${SITE}/fechado`)).blocked, true);
  assert.equal((await check("localhost:4429")).up, false);
});

test("sugere as portas que respondem, sem a do Muse Web", async () => {
  const { ports } = await app.api(`navegador/portas?extra=${SITE},${SITE6},${APP},4429`);
  assert.equal(ports.find((p) => p.port === SITE)?.title, "Loja de teste");
  assert.equal(ports.find((p) => p.port === SITE6)?.title, "Site IPv6");
  assert.ok(!ports.some((p) => p.port === APP || p.port === 4429));
});

/** Pedido cru, sem o `fetch` arrumar o caminho. */
const raw = (pathname, { method = "GET", host = `localhost:${PREVIEW}`, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port: PREVIEW, path: pathname, method, headers: { host, ...headers }, agent: false }, (res) => {
    let body = "";
    res.on("data", (chunk) => (body += chunk));
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on("error", reject);
  req.end();
});

test("mostra só arquivos de página de dentro da pasta", async () => {
  const where = `project=${encodeURIComponent(project.folder)}`;
  const { files } = await app.api(`navegador/paginas?${where}`);
  assert.deepEqual(files.sort(), ["index.html", "paginas/contato.html"]);

  const opened = await app.api("navegador/arquivo", { project: project.folder, file: "index.html" });
  assert.deepEqual(opened, { port: PREVIEW, path: "/index.html" });
  const ok = await raw("/index.html");
  assert.equal(ok.status, 200);
  assert.match(ok.body, /Padaria da pasta/);
  assert.equal(ok.headers["set-cookie"], undefined);
  assert.equal(ok.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(ok.headers["referrer-policy"], "no-referrer");
  assert.ok(ok.headers["content-security-policy"].includes(`frame-ancestors 'self' http://127.0.0.1:${APP}`));

  for (const escape of ["/.env", "/%2eenv", "/chave.pem", "/atalho/segredo.html", "/../segredo.html", "/%2e%2e/segredo.html",
    "/..%5csegredo.html", "/paginas/%2e%2e/%2e%2e/segredo.html", "/index.html::$DATA", "/index.html.", "/C:%5cWindows%5cwin.ini", "/con", "/"]) {
    const answer = await raw(escape);
    if (escape === "/") assert.equal(answer.status, 200, "a raiz mostra o index.html");
    else assert.equal(answer.status, 404, escape);
  }
  assert.equal((await raw("/index.html", { host: `exemplo.com:${PREVIEW}` })).status, 403);
  assert.equal((await raw("/index.html", { method: "POST" })).status, 405);
  assert.equal((await raw("/modulo.js", { headers: { "Service-Worker": "script" } })).status, 403);

  for (const file of ["atalho/segredo.html", "../segredo.html", ".env", "chave.pem"]) {
    await assert.rejects(app.api("navegador/arquivo", { project: project.folder, file }), (error) => error.status === 404, file);
  }
  await assert.rejects(app.api("navegador/arquivo", { project: outside.folder, file: "segredo.html" }), /Projeto desconhecido/);
});

test("o Muse Web recusa pedidos vindos do site mostrado, mesmo com o cookie certo", async () => {
  const body = JSON.stringify({ path: outside.folder });
  for (const origin of [`http://localhost:${SITE}`, `http://127.0.0.1:${SITE}`, `http://localhost:${PREVIEW}`, "null"]) {
    const post = await fetch(`${app.url}/api/projects/add`, {
      method: "POST", headers: { cookie: app.cookie, origin, "Content-Type": "application/json" }, body,
    });
    assert.equal(post.status, 403, origin);
    assert.equal((await fetch(`${app.url}/api/overview`, { headers: { cookie: app.cookie, origin } })).status, 403, origin);
  }
  assert.equal(await hasOutside(), false);
});

const panel = (selector) => `document.querySelector('#panel ${selector}')`;
const frameSrc = () => browser.evaluate(`${panel(".web-frame")}?.src`);
async function typeAddress(text) {
  await browser.evaluate(`(() => { const i = ${panel(".web-address")}; i.focus(); i.value = ""; })()`);
  await browser.type(text);
  await browser.press("Enter");
}

test("o painel abre com as sugestões e mostra o site sem lhe entregar o cookie", async () => {
  await browser.click("[aria-label=Navegador]");
  await browser.waitFor(`${panel(".web-home")}?.textContent.includes("paginas/contato.html")`);
  seen.length = 0;
  await typeAddress(`127.0.0.1:${SITE}`);
  await until(() => visits.includes(`${SITE}/`), "o site carregar");
  assert.equal(await frameSrc(), `http://localhost:${SITE}/`, "troca para localhost, onde o cookie não vai");
  assert.equal(await browser.evaluate(`${panel(".web-address")}.value`), `localhost:${SITE}`);
  const sandbox = await browser.evaluate(`${panel(".web-frame")}.getAttribute("sandbox")`);
  assert.ok(!sandbox.includes("allow-top-navigation"));
  assert.ok(await browser.evaluate(`${panel(".web-frame")}.hasAttribute("credentialless")`));
  assert.deepEqual(leaks(), [], "o site não recebe o cookie");
});

test("um site hostil dentro do painel não consegue mandar no Muse Web", async () => {
  const before = await browser.evaluate("location.href");
  report = null;
  await typeAddress(`localhost:${SITE}/ataque`);
  await until(() => report, "o site terminar o ataque");
  await sleep(500);
  assert.deepEqual(report.read, [], "não lê nem recebe resposta do Muse Web");
  assert.equal(report.museDom, "sem acesso");
  assert.equal(await browser.evaluate("location.href"), before, "não troca a página do Muse Web");
  assert.equal(await hasOutside(), false, "não acrescentou a pasta de fora");
  assert.deepEqual(leaks(), []);
  // Nem quando o próprio site pula para 127.0.0.1 o cookie vai junto.
  await typeAddress(`localhost:${SITE}/pula`);
  // A página em 127.0.0.1 ainda faz o próprio pedido (/onde): é nele que o cookie iria.
  await until(() => visits.includes(`${SITE}/pulou`), "o redirecionamento");
  assert.deepEqual(leaks(), [], "depois do redirecionamento");
  // Controle: o mesmo pedido, feito pela própria tela, funciona.
  await app.api("projects/add", { path: outside.folder });
  assert.equal(await hasOutside(), true);
  await app.api("projects/remove", { path: outside.folder });
});

test("voltar anda pelos links clicados dentro do site e depois pelos endereços", async () => {
  await browser.evaluate("document.querySelector('#panel [data-size=fit]').click()");
  visits.length = 0;
  await typeAddress(`localhost:${SITE}`);
  await until(() => visits.includes(`${SITE}/`), "a página inicial");
  await sleep(500);
  // Clique de verdade no link "Sobre a loja", dentro do quadro (cabeçalho de ~117 px).
  const box = await browser.evaluate(`(() => { const r = ${panel(".web-frame")}.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  let y = 100;
  while (!visits.includes(`${SITE}/sobre`) && y < 200) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser.send("Input.dispatchMouseEvent", { type, x: box.x + 40, y: box.y + y, button: "left", clickCount: 1 });
    }
    await sleep(300);
    y += 12;
  }
  assert.ok(visits.includes(`${SITE}/sobre`), "o link dentro do site abriu");
  const top = await browser.evaluate("location.href");
  visits.length = 0;
  await browser.click("#panel [aria-label=Voltar]");
  await until(() => visits.includes(`${SITE}/`), "voltar para a página inicial do site");
  assert.equal(await browser.evaluate("location.href"), top);
  // Sem mais páginas dentro do site, volta para o endereço anterior.
  await browser.click("#panel [aria-label=Voltar]");
  await browser.waitFor(`${panel(".web-address")}.value === "localhost:${SITE}/pula"`);
});

test("recarregar busca a página de novo mesmo quando o servidor deixa guardar", async () => {
  const hits = () => seen.filter((r) => r.url.startsWith("/simples?_atualizado=")).length;
  seen.length = 0;
  await typeAddress(`localhost:${SITE}/simples`);
  await until(() => hits() === 1, "abrir");
  await sleep(500);
  await browser.click("#panel [aria-label=Recarregar]");
  await until(() => hits() === 2, "recarregar");
  assert.equal(await browser.evaluate(`${panel(".web-out")}.href`), `http://localhost:${SITE}/simples`);
});

test("tamanhos de celular, tablet e computador", async () => {
  await typeAddress(`localhost:${SITE6}`);
  await until(() => visits.includes(`${SITE6}/`), "o site só em IPv6");
  for (const [size, width] of [["phone", 375], ["tablet", 768], ["computer", 1280]]) {
    await browser.evaluate(`document.querySelector('#panel [data-size=${size}]').click()`);
    assert.equal(await browser.evaluate(`${panel(".web-frame")}.offsetWidth`), width);
    const fits = await browser.evaluate(`(() => { const f = ${panel(".web-frame")}.getBoundingClientRect(), s = ${panel(".web-stage")}.getBoundingClientRect(); return f.left >= s.left && f.right <= s.right + 1 && f.bottom <= s.bottom + 1; })()`);
    assert.ok(fits, `${size} cabe no painel`);
  }
});

test("site fora do ar: explica e deixa tentar de novo", async () => {
  await typeAddress("localhost:4429");
  await browser.waitFor(`${panel(".web-notice")}?.textContent.includes("Nada respondeu em localhost:4429")`);
  await typeAddress(`localhost:${APP}`);
  await browser.waitFor(`${panel(".web-notice")}?.textContent.includes("própria Musa")`);
  assert.equal(await frameSrc(), undefined);
  await typeAddress(`localhost:${SITE}/fechado`);
  await browser.waitFor(`${panel(".web-notice")}?.textContent.includes("não deixa ser mostrado")`);
});

test("abre um .html da pasta em outra origem, com estilo, módulos e sem acesso ao Muse Web", async () => {
  await browser.evaluate("window.__msg = null; addEventListener('message', (e) => { window.__msg = { ...e.data, from: e.origin }; })");
  await browser.click("#panel [data-size=fit]");
  await typeAddress("index.html");
  const msg = await browser.waitFor("window.__msg");
  assert.equal(msg.from, `http://localhost:${PREVIEW}`);
  assert.equal(msg.muse, "recusado");
  assert.equal(msg.cookie, "");
  assert.equal(msg.nome, "Padaria");
  assert.equal(msg.style, "rgb(251, 247, 239)", "o estilo com caminho a partir da raiz foi aplicado");
  assert.equal(await browser.evaluate(`${panel(".web-address")}.value`), "arquivo: index.html");
  assert.equal(await hasOutside(), false);
});

test("um endereço local na conversa abre no painel", async () => {
  await browser.click("#panel [aria-label='Fechar painel']");
  await browser.evaluate("document.querySelector('#input').focus()");
  await browser.type(`O site está em http://127.0.0.1:${SITE}/sobre agora`);
  await browser.press("Enter");
  await browser.waitFor("document.querySelector('#transcript .agent a')", 30_000);
  visits.length = 0;
  await browser.evaluate("document.querySelector('#transcript .agent a').click()");
  await until(() => visits.includes(`${SITE}/sobre`), "o link abrir no painel");
  assert.equal(await frameSrc(), `http://localhost:${SITE}/sobre`);
  // Clicar de novo com o painel aberto não o fecha, e a porta citada aparece nas sugestões.
  await browser.evaluate("document.querySelector('#transcript .agent a').click()");
  await browser.click("#panel [aria-label='Sites e páginas disponíveis']");
  await browser.waitFor(`${panel(".web-home")}?.textContent.includes("localhost:${SITE} · citado na conversa")`);
  await browser.click("#panel [aria-label=Voltar]");
  await browser.waitFor(`${panel(".web-frame")}?.src === "http://localhost:${SITE}/sobre"`);
});

test("prints do painel no tema escuro", { skip: !process.env.MUSE_WEB_PRINTS }, async () => {
  const shot = (name) => browser.screenshot(path.join(process.env.MUSE_WEB_PRINTS, name));
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await typeAddress(`localhost:${SITE}`);
  await sleep(1200);
  await shot("navegador-site.png");
  await browser.evaluate("document.querySelector('#panel [data-size=phone]').click()");
  await sleep(600);
  await shot("navegador-celular.png");
  await browser.click("#panel [aria-label='Sites e páginas disponíveis']");
  await sleep(2600);
  await shot("navegador-sugestoes.png");
  await typeAddress("localhost:4429");
  await sleep(4000);
  await shot("navegador-fora-do-ar.png");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate("document.querySelector('#panel [data-size=fit]').click()");
  await typeAddress("index.html");
  await sleep(1500);
  await shot("navegador-estreito.png");
});

test("sem erros no programa", () => {
  assert.doesNotMatch(app.log(), /não carregou|TypeError|ReferenceError/);
  // Só o que o próprio teste provoca (ataques recusados e endereços inválidos) pode aparecer.
  const unexpected = browser.errors.filter((e) => !/Failed to load resource|CORS|Access to |sandbox|Refused|X-Frame|navigat|Permissions policy/i.test(e));
  assert.deepEqual(unexpected, []);
});
