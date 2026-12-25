// Páginas "Projetos" e "Biblioteca": resumo de cada pasta, instruções do projeto e arquivos que vale a
// pena reabrir. Tudo vem das pastas da lista de projetos; nenhuma conversa antiga é aberta.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { listProjects } from "../projects.mjs";
import { inspect } from "../workspace.mjs";

const TYPES = {
  documento: ["md", "markdown", "txt", "pdf", "doc", "docx", "odt", "rtf"],
  pagina: ["html", "htm"],
  imagem: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"],
  planilha: ["csv", "tsv", "xls", "xlsx", "ods"],
  apresentacao: ["ppt", "pptx", "odp"],
};
const TYPE_OF = new Map(Object.entries(TYPES).flatMap(([type, list]) => list.map((ext) => [ext, type])));
const IMAGE_MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
};

// Pastas de programa, não de trabalho. Pastas que começam com "." ou "$" também ficam de fora.
const SKIP = new Set(["node_modules", "vendor", "dist", "build", "target", "coverage", "__pycache__", "venv",
  "site-packages", "bower_components", "appdata"]);
const NOISE = /^(agents\.md|claude\.md|license(\..*)?|requirements[\w-]*\.txt|cmakelists\.txt|robots\.txt)$/i;

const MAX_ENTRIES = 8000; // itens olhados por projeto
const MAX_DEPTH = 6;
const MAX_PER_PROJECT = 300; // os modificados mais recentemente
const MAX_PREVIEW = 200 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;
const INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md"];
const MAX_INSTRUCTIONS = 200 * 1024;

const WINDOWS = process.platform === "win32";
const same = (a, b) => (WINDOWS ? (a ?? "").toLowerCase() === (b ?? "").toLowerCase() : a === b);
const extensionOf = (name) => path.extname(name).slice(1).toLowerCase();
const typeOf = (name) => (NOISE.test(name) ? undefined : TYPE_OF.get(extensionOf(name)));
const hidden = (name) => name.startsWith(".") || name.startsWith("$");

/** `inner` está dentro de `outer` (e não é a própria pasta)? */
function inside(outer, inner) {
  const rel = path.relative(outer, inner);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** A pasta do usuário, o disco inteiro e o que os contém: grandes e pessoais demais para vasculhar. */
function tooWide(folder) {
  const home = homedir();
  return path.dirname(folder) === folder || same(path.resolve(folder), path.resolve(home)) || inside(folder, home);
}

async function branchOf(root) {
  try {
    for (let dir = root; ; dir = path.dirname(dir)) {
      const dotGit = await lstat(path.join(dir, ".git")).catch(() => null);
      if (dotGit) {
        // Caso comum: ler o HEAD basta. Subpasta de repositório ou worktree: o Git responde.
        if (dir !== root || !dotGit.isDirectory()) return (await inspect(root)).branch;
        const head = path.join(dir, ".git", "HEAD");
        const info = await lstat(head);
        if (!info.isFile() || info.size > 1024) return null;
        return /^ref: refs\/heads\/(.+)$/.exec((await readFile(head, "utf8")).trim())?.[1] ?? null;
      }
      if (path.dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

/** Anda pela pasta sem seguir atalhos nem junções (eles não aparecem como pasta nem como arquivo). */
async function walk(root, others) {
  const found = [];
  const depth = tooWide(root) ? 0 : MAX_DEPTH;
  const queue = [{ dir: "", level: 0 }];
  let seen = 0;
  let cut = false;
  while (queue.length) {
    const { dir, level } = queue.shift();
    let entries;
    try {
      entries = await readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) {
        cut = true;
        queue.length = 0;
        break;
      }
      if (hidden(entry.name)) continue;
      const file = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name.toLowerCase())) continue;
        // Um projeto dentro de outro aparece só no de dentro.
        if (others.some((other) => same(other, path.join(root, file)))) continue;
        if (level >= depth) cut = true;
        else queue.push({ dir: file, level: level + 1 });
      } else if (entry.isFile() && typeOf(entry.name)) {
        found.push(file);
      }
    }
  }
  const files = [];
  for (let i = 0; i < found.length; i += 64) {
    const batch = await Promise.all(found.slice(i, i + 64).map(async (file) => {
      const info = await lstat(path.join(root, file)).catch(() => null);
      return info?.isFile() ? { file, size: info.size, at: info.mtime.toISOString() } : null;
    }));
    files.push(...batch.filter(Boolean));
  }
  files.sort((a, b) => b.at.localeCompare(a.at));
  if (files.length > MAX_PER_PROJECT) cut = true;
  return { files: files.slice(0, MAX_PER_PROJECT), cut, shallow: depth === 0 };
}

/** Abre no Explorador ou no programa padrão. Recebe só caminhos já conferidos. */
export function launchSystem(how, target) {
  let command;
  let args;
  if (WINDOWS) {
    // Caminho completo: um explorer.exe largado em algum projeto não pode ser chamado no lugar.
    command = path.join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe");
    // Entre aspas na mão: o Explorador separa em vírgulas o que vier sem elas. Nome de arquivo não tem aspas.
    args = [how === "mostrar" ? `/select,"${target}"` : `"${target}"`];
  } else if (process.platform === "darwin") {
    command = "/usr/bin/open";
    args = how === "mostrar" ? ["-R", target] : [target];
  } else {
    command = "xdg-open";
    args = [how === "mostrar" ? path.dirname(target) : target];
  }
  spawn(command, args, { cwd: homedir(), stdio: "ignore", detached: true, windowsVerbatimArguments: true })
    .on("error", (error) => console.error("Abrir:", error.message))
    .unref();
}

export default function biblioteca(context, { launch = launchSystem } = {}) {
  const { UserError } = context;
  const roots = new Map(); // projeto -> { until, root }: várias miniaturas não precisam listar tudo de novo

  /** A pasta real de um projeto da lista. */
  async function rootOf(project) {
    if (typeof project !== "string" || !project) throw new UserError("Projeto desconhecido.", 404);
    let entry = roots.get(project);
    if (!entry || entry.until < Date.now()) {
      entry = { until: Date.now() + 3000, root: context.rootFor(new URLSearchParams({ project })).then((folder) => realpath(folder)) };
      roots.set(project, entry);
      entry.root.catch(() => roots.delete(project));
    }
    return entry.root;
  }

  /** Um arquivo da biblioteca: dentro do projeto depois de resolver atalhos, visível e de um tipo aceito. */
  async function locate(project, file) {
    const root = await rootOf(project);
    const missing = new UserError("Arquivo não encontrado neste projeto.", 404);
    if (typeof file !== "string" || !file || file.includes("\0") || (WINDOWS && file.includes(":"))) throw missing;
    const full = await realpath(path.resolve(root, file)).catch(() => null);
    if (!full || !inside(root, full)) throw missing;
    const parts = path.relative(root, full).split(path.sep);
    const type = typeOf(parts.at(-1));
    if (parts.some(hidden) || !type) throw missing;
    const info = await stat(full);
    if (!info.isFile()) throw missing;
    return { root, full, file: parts.join("/"), name: parts.at(-1), ext: extensionOf(full), type, size: info.size, at: info.mtime.toISOString() };
  }

  async function projectList() {
    return listProjects(await context.hub.listSessions());
  }

  async function projects() {
    const sessions = await context.hub.listSessions();
    const list = await listProjects(sessions);
    const result = await Promise.all(list.map(async (project) => {
      const mine = sessions.filter((s) => s.workspaceRoot && same(s.workspaceRoot, project.path));
      const lastAt = mine.map((s) => s.at).filter(Boolean).sort().at(-1) ?? null;
      const instructions = [];
      if (project.exists) {
        for (const name of INSTRUCTIONS) {
          if (await lstat(path.join(project.path, name)).catch(() => null)) instructions.push(name);
        }
      }
      return { ...project, conversations: mine.length, lastAt, instructions, branch: project.exists ? await branchOf(project.path) : null };
    }));
    result.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? "") || a.name.localeCompare(b.name, "pt-BR"));
    return { projects: result };
  }

  async function files() {
    const list = (await projectList()).filter((p) => p.exists);
    const real = await Promise.all(list.map((p) => realpath(p.path).catch(() => null)));
    const found = [];
    const notes = [];
    await Promise.all(list.map(async (project, i) => {
      const root = real[i];
      if (!root) return;
      const { files: mine, cut, shallow } = await walk(root, real.filter((other) => other && inside(root, other)));
      if (shallow) notes.push(`${project.name}: é uma pasta ampla demais; só aparecem os arquivos soltos nela.`);
      else if (cut) notes.push(`${project.name}: é grande; aparecem só parte dos arquivos.`);
      for (const item of mine) {
        const name = item.file.slice(item.file.lastIndexOf("/") + 1);
        found.push({ project: project.path, projectName: project.name, name, type: typeOf(name), ext: extensionOf(name), ...item });
      }
    }));
    found.sort((a, b) => b.at.localeCompare(a.at));
    return { files: found, notes, projects: list.map(({ path: folder, name }) => ({ path: folder, name })) };
  }

  async function readStart(full, limit) {
    const handle = await open(full, "r");
    try {
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async function preview(_, query) {
    const found = await locate(query.get("project"), query.get("file"));
    const { full, root, ...info } = found;
    const result = { ...info, path: full };
    if (found.type === "imagem") return { ...result, kind: found.size <= MAX_IMAGE ? "imagem" : "nenhuma" };
    if (!["md", "markdown", "txt", "html", "htm", "csv", "tsv"].includes(found.ext)) return { ...result, kind: "nenhuma" };
    const bytes = await readStart(full, Math.min(found.size, MAX_PREVIEW));
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe; // o PowerShell antigo grava assim
    const text = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes);
    if (text.includes("\0")) return { ...result, kind: "nenhuma" };
    const kind = ["md", "markdown"].includes(found.ext) ? "markdown" : ["csv", "tsv"].includes(found.ext) ? "tabela" : "codigo";
    return { ...result, kind, text, truncated: found.size > MAX_PREVIEW };
  }

  // Imagem servida à parte. O "sandbox" impede que um SVG aberto direto rode código na origem do Muse Web.
  async function image(req, res, query) {
    const found = await locate(query.get("project"), query.get("file"));
    if (found.type !== "imagem" || found.size > MAX_IMAGE) throw new UserError("Sem prévia para este arquivo.", 415);
    res.writeHead(200, {
      "Content-Type": IMAGE_MIME[found.ext],
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      "X-Muse-Web": "1",
    });
    createReadStream(found.full).on("error", () => res.destroy()).pipe(res);
  }

  async function openOutside({ project, file, como }) {
    if (!["pasta", "programa"].includes(como)) throw new UserError("Pedido inválido.");
    if (file === undefined) {
      launch("abrir", await rootOf(project));
      return {};
    }
    const found = await locate(project, file);
    launch(como === "pasta" ? "mostrar" : "abrir", found.full);
    return {};
  }

  /** AGENTS.md ou CLAUDE.md na raiz. Atalhos não são seguidos: poderiam apontar para qualquer lugar. */
  async function instruction(root, name) {
    const full = path.join(root, name);
    const base = { name, exists: true, editable: false, text: "", version: null };
    let info;
    try {
      info = await lstat(full);
    } catch (error) {
      if (error.code === "ENOENT") return { ...base, exists: false, editable: true };
      return { ...base, reason: "Não consegui ler este arquivo." };
    }
    if (info.isSymbolicLink() || !info.isFile()) return { ...base, reason: "É um atalho para outro lugar. Edite o original." };
    if (info.size > MAX_INSTRUCTIONS) return { ...base, reason: "Grande demais para editar aqui (mais de 200 KB)." };
    const bytes = await readFile(full);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return { ...base, reason: "O arquivo não está em UTF-8. Abra em outro editor." };
    }
    if (text.includes("\0")) return { ...base, reason: "O arquivo não parece ser texto." };
    return {
      ...base,
      editable: true,
      text: text.replace(/^\ufeff/, "").replaceAll("\r\n", "\n"),
      version: createHash("sha256").update(bytes).digest("hex"),
      bom: text.startsWith("\ufeff"),
      crlf: text.includes("\r\n"),
    };
  }

  async function readInstructions(_, query) {
    const root = await rootOf(query.get("project"));
    return { files: await Promise.all(INSTRUCTIONS.map((name) => instruction(root, name))) };
  }

  async function saveInstructions({ project, name, text, version }) {
    if (!INSTRUCTIONS.includes(name)) throw new UserError("Só dá para gravar AGENTS.md e CLAUDE.md.");
    if (typeof text !== "string" || text.includes("\0")) throw new UserError("Texto inválido.");
    if (Buffer.byteLength(text) > MAX_INSTRUCTIONS) throw new UserError("Texto grande demais (limite de 200 KB).", 413);
    const root = await rootOf(project);
    const current = await instruction(root, name);
    if (!current.editable) throw new UserError(current.reason, 409);
    if (current.version !== (version ?? null)) {
      throw new UserError("O arquivo mudou no computador depois que você abriu. Recarregue para ver a versão atual.", 409);
    }
    let content = text.replace(/^\ufeff/, "").replaceAll("\r\n", "\n");
    if (current.crlf) content = content.replaceAll("\n", "\r\n");
    if (current.bom) content = `\ufeff${content}`;
    // Grava à parte e troca de uma vez: não corrompe no meio e não escreve "através" de um atalho.
    const temp = path.join(root, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(temp, content, { flag: "wx" });
      await rename(temp, path.join(root, name));
    } catch (error) {
      await unlink(temp).catch(() => {});
      console.error("Instruções:", error.message);
      throw new UserError(`Não consegui gravar ${name}. Confira se o arquivo não está somente leitura ou aberto em outro programa.`, 500);
    }
    return { version: (await instruction(root, name)).version };
  }

  return {
    routes: {
      "GET /api/biblioteca/projetos": projects,
      "GET /api/biblioteca/arquivos": files,
      "GET /api/biblioteca/previa": preview,
      "GET /api/biblioteca/instrucoes": readInstructions,
      "POST /api/biblioteca/instrucoes": saveInstructions,
      "POST /api/biblioteca/abrir": openOutside,
    },
    raw: { "GET /api/biblioteca/imagem": image },
  };
}
