// Painel Arquivos: nada escapa da pasta do projeto, salvar não apaga mudanças alheias, e a tela funciona.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, link, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const WIN = process.platform === "win32";
const PRINTS = process.env.MUSE_WEB_PRINTS;
let app;
let browser;
let base;
let project;
let outside;

const at = (...parts) => path.join(project, ...parts);
const text = (file) => readFile(file, "utf8");
const query = (extra) => new URLSearchParams({ project, ...extra });
const read = (file) => app.api(`arquivos/ler?${query({ path: file })}`);
const list = (dir = "") => app.api(`arquivos/lista?${query({ dir })}`);
const state = (file) => app.api(`arquivos/estado?${query({ path: file })}`);
const save = (file, content, version, extra) => app.api("arquivos/salvar", { project, path: file, content, version, eol: "lf", bom: false, ...extra });

// Um PNG de 32x32 gerado na hora (verde-água), para ver a imagem de verdade.
async function png() {
  const { deflateSync, crc32 } = await import("node:zlib");
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(160, 0);
  header.writeUInt32BE(100, 4);
  header.set([8, 2], 8);
  const line = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 160 }, () => [42, 157, 143]).flat())]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 100 }, () => line)))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CODE = `// Carrinho de compras
import { formatar } from "./util.js";

export function total(itens) {
  let soma = 0;
  for (const item of itens) {
    soma += item.preco * item.quantidade;
  }
  return formatar(soma);
}
`;

before(async () => {
  base = await tempFolder("arquivos");
  project = path.join(base.folder, "loja");
  outside = path.join(base.folder, "segredo");
  await mkdir(at("src", "util"), { recursive: true });
  await mkdir(at(".git", "hooks"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(outside, "senha.txt"), "nao pode sair\n");
  await writeFile(at(".git", "config"), "[core]\n");
  await writeFile(at("src", "carrinho.js"), CODE);
  await writeFile(at("src", "util", "formatar.js"), "export const formatar = (n) => n.toFixed(2);\n");
  await writeFile(at("leia-me.md"), "# Loja\r\n\r\nExemplo.\r\n");
  await writeFile(at("com-bom.txt"), "\uFEFFação\n");
  await writeFile(at("latin1.txt"), Buffer.from([0x61, 0xe7, 0xe3, 0x6f, 0x0a]));
  await writeFile(at("dados.bin"), Buffer.from([1, 0, 2, 0]));
  await writeFile(at("grande.log"), "x".repeat(2 * 1024 * 1024 + 1));
  await writeFile(at("foto.png"), await png());
  await writeFile(at("logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18"/></svg>\n');
  // Junções não pedem administrador no Windows.
  await symlink(outside, at("fuga"), "junction");
  await symlink(at(".git"), at("atalho-git"), "junction");
  await symlink(at("src"), at("atalho-src"), "junction");

  app = await startApp({ port: 4411 });
  // O caminho devolvido é o desta pasta: a lista de projetos também traz pastas de conversas que já existem.
  project = (await app.api("projects/add", { path: project })).path;
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await base?.remove();
});

const refused = (work, status = [400, 403, 404]) => assert.rejects(work, (error) => [status].flat().includes(error.status), "devia ter sido recusado");

test("lista a pasta sem o .git e marca atalho que sai do projeto", async () => {
  const { entries } = await list();
  const byName = Object.fromEntries(entries.map((e) => [e.name, e.type]));
  assert.equal(byName[".git"], undefined);
  assert.equal(byName.src, "dir");
  assert.equal(byName.fuga, "outside");
  assert.equal(byName["atalho-src"], "dir");
  assert.equal(byName["leia-me.md"], "file");
  assert.equal(entries[0].type, "dir");
  assert.deepEqual((await list("src/util")).entries.map((e) => e.path), ["src/util/formatar.js"]);
});

test("não lê nem lista nada fora da pasta", async () => {
  const escapes = [
    "../segredo/senha.txt", "..\\segredo\\senha.txt", "src/../../segredo/senha.txt", "src\\..\\..\\segredo\\senha.txt",
    path.join(outside, "senha.txt"), "/etc/passwd", "\\\\servidor\\pasta\\x", "C:segredo", "fuga/senha.txt", "a\0b",
  ];
  if (WIN) escapes.push("src/.. /x", "NUL", "src/con.txt", "leia-me.md::$DATA", "src./carrinho.js");
  for (const escape of escapes) {
    await refused(read(escape));
    await refused(state(escape));
    await refused(list(escape));
  }
});

test("não grava fora da pasta", async () => {
  for (const escape of ["../segredo/novo.txt", path.join(outside, "novo.txt"), "fuga/senha.txt", "fuga/novo.txt", "src/../../segredo/novo.txt"]) {
    await refused(save(escape, "invadido", ""));
  }
  await refused(app.api("arquivos/salvar", { project: outside, path: "senha.txt", content: "x", version: "" }), 404);
  await refused(app.api(`arquivos/ler?${new URLSearchParams({ project: outside, path: "senha.txt" })}`), 404);
  await refused(app.api(`arquivos/ler?${new URLSearchParams({ sessionId: "nao-existe", path: "x" })}`), 409);
  assert.equal(await text(path.join(outside, "senha.txt")), "nao pode sair\n");
  await assert.rejects(text(path.join(outside, "novo.txt")));
});

test("não grava dentro do .git, por nenhum caminho", async () => {
  const { version, readonly } = await read(".git/config");
  assert.match(readonly, /\.git/);
  const ways = [".git/config", ".GIT/config", "atalho-git/config"];
  if (WIN) ways.push(".git./config", ".git /config", ".git::$INDEX_ALLOCATION/config");
  for (const way of ways) await refused(save(way, "[core]\n\tfsmonitor = mal.exe\n", version));
  await refused(save(".git/hooks/pre-commit", "mal", ""));
  await refused(save("atalho-git/hooks/pre-commit", "mal", ""));
  if (WIN) {
    // Nome curto do Windows (8.3), quando o disco tem.
    const short = await save("GIT~1/config", "mal", version).then((r) => r, (e) => e);
    assert.ok(short instanceof Error || short.conflict, "GIT~1 não pode gravar");
  }
  assert.equal(await text(at(".git", "config")), "[core]\n");
  await assert.rejects(text(at(".git", "hooks", "pre-commit")));
});

test("não grava através de hard link nem de link de arquivo para fora", async (t) => {
  await link(path.join(outside, "senha.txt"), at("igual.txt"));
  const file = await read("igual.txt");
  assert.match(file.readonly, /hard link/);
  await refused(save("igual.txt", "invadido", file.version), 403);
  assert.equal(await text(path.join(outside, "senha.txt")), "nao pode sair\n");
  await rm(at("igual.txt"));

  try {
    await symlink(path.join(outside, "senha.txt"), at("link.txt"), "file");
    await symlink(path.join(outside, "criado.txt"), at("quebrado.txt"), "file");
  } catch (error) {
    return t.diagnostic(`link de arquivo não criado (${error.code}); a junção já foi testada`);
  }
  await refused(read("link.txt"), 403);
  await refused(save("link.txt", "invadido", ""), 403);
  await refused(save("quebrado.txt", "invadido", ""), 403);
  await assert.rejects(text(path.join(outside, "criado.txt")));
  await rm(at("link.txt"));
  await rm(at("quebrado.txt"));
});

test("salva mantendo CRLF e BOM, e não passa por cima de mudança no disco", async () => {
  const readme = await read("leia-me.md");
  assert.equal(readme.eol, "crlf");
  assert.equal(readme.content, "# Loja\n\nExemplo.\n");
  const saved = await save("leia-me.md", "# Loja\n\nNova.\n", readme.version, { eol: "crlf" });
  assert.equal(await text(at("leia-me.md")), "# Loja\r\n\r\nNova.\r\n");
  assert.equal((await state("leia-me.md")).version, saved.version);

  const bom = await read("com-bom.txt");
  assert.equal(bom.bom, true);
  assert.equal(bom.content, "ação\n");
  await save("com-bom.txt", "ações\n", bom.version, { bom: true });
  assert.equal(await text(at("com-bom.txt")), "\uFEFFações\n");

  await writeFile(at("leia-me.md"), "mudou por fora\n");
  const conflict = await save("leia-me.md", "minha versão\n", saved.version);
  assert.equal(conflict.conflict, true);
  assert.equal(await text(at("leia-me.md")), "mudou por fora\n");
  await save("leia-me.md", "minha versão\n", conflict.version);
  assert.equal(await text(at("leia-me.md")), "minha versão\n");

  await writeFile(at("some.txt"), "a\n");
  const gone = await read("some.txt");
  await rm(at("some.txt"));
  assert.deepEqual(await save("some.txt", "b\n", gone.version), { conflict: true, deleted: true });
  await save("some.txt", "b\n", "");
  assert.equal(await text(at("some.txt")), "b\n");
  await rm(at("some.txt"));

  // Por um atalho que fica dentro do projeto pode.
  const inner = await read("atalho-src/util/formatar.js");
  await save("atalho-src/util/formatar.js", inner.content, inner.version);
});

test("imagem, binário, grande demais, outra codificação e somente leitura", async () => {
  assert.equal((await read("foto.png")).mime, "image/png");
  assert.equal((await read("dados.bin")).kind, "binary");
  const big = await read("grande.log");
  assert.equal(big.kind, "large");
  assert.equal(big.content, undefined);
  assert.equal((await state("grande.log")).version, big.version);
  const latin = await read("latin1.txt");
  assert.equal(latin.content, "ação\n");
  assert.match(latin.readonly, /UTF-8/);
  await refused(save("latin1.txt", "x", latin.version), 415);
  await refused(save("src/carrinho.js", "x".repeat(3 * 1024 * 1024), "y"), 413);

  await writeFile(at("travado.txt"), "a\n");
  const locked = await read("travado.txt");
  await chmod(at("travado.txt"), 0o444);
  await refused(save("travado.txt", "b\n", locked.version), 403);
  await chmod(at("travado.txt"), 0o666);
  await rm(at("travado.txt"));
});

test("salvar pede o cookie e recusa outro site", async () => {
  const body = JSON.stringify({ project, path: "src/carrinho.js", content: "x", version: "y" });
  for (const headers of [{}, { cookie: app.cookie, origin: "http://outro.exemplo" }]) {
    const response = await fetch(`${app.url}/api/arquivos/salvar`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
    assert.equal(response.status, 403);
  }
});

// ---------- na tela ----------

const row = (file) => `.arq-row[data-path="${file}"]`;
const openRow = async (file) => {
  await browser.waitFor(`document.querySelector('${row(file)}')`);
  await browser.click(row(file));
};
const editorValue = "document.querySelector('.arq-text')?.value";
const button = (label) => `[...document.querySelectorAll('#panel button')].find(b => b.textContent === ${JSON.stringify(label)})`;
const shot = async (name) => PRINTS && browser.screenshot(path.join(PRINTS, name));

test("abre o painel, navega na árvore e abre um arquivo", async () => {
  await writeFile(at("leia-me.md"), "# Loja\r\n\r\nExemplo.\r\n");
  // Um repositório de verdade, para o resto do programa não estranhar a pasta .git de mentira.
  await rm(at(".git"), { recursive: true, force: true });
  try {
    execFileSync("git", ["init", "-q"], { cwd: project });
  } catch {
    // sem Git: segue sem
  }
  browser = await openBrowser(app.url, { width: 1400, height: 850 });
  await browser.waitFor("document.querySelector('[aria-label=\"Arquivos\"]') && document.querySelector('#projects .project')");
  await browser.click("#folder");
  await browser.evaluate(`[...document.querySelectorAll(".menu-folder .menu-item")].find(b => b.title === ${JSON.stringify(project)}).click()`);
  await browser.waitFor(`document.querySelector('#folder').title === ${JSON.stringify(project)}`);
  await browser.click('[aria-label="Arquivos"]');
  await openRow("src");
  await openRow("src/carrinho.js");
  await browser.waitFor(`${editorValue}?.includes('export function total')`);
  assert.equal(await browser.evaluate("document.querySelector('.arq-gutter').textContent.split('\\n').length"), CODE.split("\n").length);
});

test("edita com Tab e Enter, salva com Ctrl+S", async () => {
  await browser.evaluate(`(() => { const t = document.querySelector('.arq-text'); t.focus(); const at = t.value.indexOf('  return'); t.setSelectionRange(at, at); })()`);
  await browser.type("  // arredonda no fim");
  await browser.press("Enter");
  assert.ok((await browser.evaluate(editorValue)).includes("  // arredonda no fim\n    return"), "Enter mantém o recuo");
  await browser.waitFor("document.querySelector('.arq-dot') && !document.querySelector('.arq-save').disabled");
  await shot("arquivos-editando.png");
  await browser.press("s", { ctrl: true, code: "KeyS" });
  await browser.waitFor("document.querySelector('.arq-ok')?.textContent === 'Salvo.'");
  assert.ok((await text(at("src", "carrinho.js"))).includes("// arredonda no fim"));
  assert.equal(await browser.evaluate("document.querySelector('.arq-dot') === null"), true);
});

test("recarrega sozinho quando o arquivo muda no disco", async () => {
  await writeFile(at("src", "carrinho.js"), "// o Muse reescreveu\n");
  await browser.waitFor(`${editorValue} === '// o Muse reescreveu\\n'`);
});

test("com edição pendente, avisa antes de salvar por cima", async () => {
  await browser.evaluate("(() => { const t = document.querySelector('.arq-text'); t.focus(); t.setSelectionRange(0, 0); })()");
  await browser.type("meu texto\n");
  await writeFile(at("src", "carrinho.js"), "// mudou de novo\n");
  await browser.press("s", { ctrl: true, code: "KeyS" });
  await browser.waitFor("document.querySelector('.arq-notice:not([hidden])')");
  assert.equal(await text(at("src", "carrinho.js")), "// mudou de novo\n");
  assert.ok((await browser.evaluate(editorValue)).startsWith("meu texto"), "o que a pessoa escreveu continua");
  await shot("arquivos-conflito.png");
  await browser.evaluate(`${button("Salvar por cima")}.click()`);
  await browser.waitFor("document.querySelector('.arq-ok')?.textContent === 'Salvo.'");
  assert.ok((await text(at("src", "carrinho.js"))).startsWith("meu texto\n"));
});

test("o que não foi salvo continua lá depois de fechar o painel", async () => {
  await browser.type("rascunho ");
  await browser.click('[aria-label="Fechar painel"]');
  await browser.click('[aria-label="Arquivos"]');
  await browser.waitFor(`${editorValue}?.includes('rascunho ')`);
  await browser.evaluate(`${button("Descartar")}.click()`);
  await browser.waitFor(`${editorValue} === 'meu texto\\n// o Muse reescreveu\\n'`);
});

test("Esc no editor só sai dele", async () => {
  await browser.evaluate("document.querySelector('.arq-text').focus()");
  await browser.press("Escape");
  assert.equal(await browser.evaluate("document.activeElement.classList.contains('arq-text')"), false);
});

test("cita o arquivo e as linhas na mensagem", async () => {
  await browser.click('[aria-label="Citar este arquivo na mensagem"]');
  assert.equal(await browser.evaluate("document.querySelector('#input').value"), "@src/carrinho.js ");
  await browser.evaluate("(() => { document.querySelector('#input').value = ''; const t = document.querySelector('.arq-text'); t.focus(); t.setSelectionRange(0, t.value.length); })()");
  await browser.click('[aria-label="Citar este arquivo na mensagem"]');
  assert.equal(await browser.evaluate("document.querySelector('#input').value"), "@src/carrinho.js (linhas 1 a 2) ");
  await browser.evaluate("document.querySelector('#input').value = ''");
  await browser.click('[aria-label="Citar leia-me.md na mensagem"]');
  assert.equal(await browser.evaluate("document.querySelector('#input').value"), "@leia-me.md ");
  await browser.evaluate("document.querySelector('#input').value = ''; document.querySelector('#input').dispatchEvent(new Event('input'))");
});

test("mostra imagem, SVG e procura pelo nome", async () => {
  await openRow("foto.png");
  await browser.waitFor("document.querySelector('.arq-picture img')?.naturalWidth === 160");
  await browser.waitFor("document.querySelector('.arq-foot').textContent.includes('160 × 100')");
  await shot("arquivos-imagem.png");
  await openRow("logo.svg");
  await browser.waitFor("document.querySelector('.arq-picture img')?.naturalWidth === 40");
  await browser.evaluate(`${button("Código")}.click()`);
  await browser.waitFor(`${editorValue}?.startsWith('<svg')`);

  await browser.evaluate("(() => { const s = document.querySelector('.arq-search'); s.focus(); s.value = 'format'; s.dispatchEvent(new Event('input')); })()");
  // A junção "atalho-src" pode fazer o mesmo arquivo aparecer duas vezes.
  await browser.waitFor(`document.querySelector('${row("src/util/formatar.js")}') && [...document.querySelectorAll('.arq-row')].every(b => b.dataset.path.endsWith('formatar.js'))`);
  await openRow("src/util/formatar.js");
  await browser.waitFor(`${editorValue}?.includes('toFixed')`);
  await browser.evaluate("(() => { const s = document.querySelector('.arq-search'); s.value = ''; s.dispatchEvent(new Event('input')); })()");
});

test("arquivo novo no disco aparece na árvore, e a tela estreita mostra um de cada vez", async () => {
  await writeFile(at("src", "novo.js"), "1\n");
  await browser.click('[aria-label="Atualizar a lista de arquivos"]');
  await browser.waitFor(`document.querySelector('${row("src/novo.js")}')`);
  await openRow("src/carrinho.js");
  await writeFile(at("src", "carrinho.js"), CODE);
  await browser.waitFor(`${editorValue}?.includes('export function total')`);
  const scheme = (value) => browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  await scheme("light");
  await shot("arquivos-claro.png");
  await scheme("dark");
  await browser.evaluate("document.querySelector('.arq-text').focus()");
  await shot("arquivos-escuro.png");

  // Arquivo comprido: os números acompanham a rolagem até o fim.
  await writeFile(at("src", "comprido.js"), Array.from({ length: 500 }, (_, i) => `const v${i} = "${"x".repeat(i % 120)}";`).join("\n"));
  await browser.click('[aria-label="Atualizar a lista de arquivos"]');
  await openRow("src/comprido.js");
  await browser.waitFor(`${editorValue}?.includes('const v499')`);
  await browser.evaluate("(() => { const t = document.querySelector('.arq-text'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollTop = t.scrollHeight; t.scrollLeft = 0; })()");
  await browser.waitFor("Math.abs(document.querySelector('.arq-gutter').scrollTop - document.querySelector('.arq-text').scrollTop) < 1");
  await shot("arquivos-comprido.png");
  await openRow("src/carrinho.js");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 420, height: 800, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate("window.dispatchEvent(new Event('resize'))");
  await browser.waitFor("document.querySelector('.arq-tree').hidden !== document.querySelector('.arq-main').hidden");
  await new Promise((resolve) => setTimeout(resolve, 500)); // a barra lateral termina de sair
  await shot("arquivos-estreito.png");
  assert.deepEqual(browser.errors, []);
});
