// Painel "Arquivos": lista pastas, lê e salva arquivos, sempre presos à pasta do projeto.
// A pasta vem só de `context.rootFor`; do navegador chega apenas um caminho relativo a ela.
import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

const WIN = process.platform === "win32";
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_ENTRIES = 1500;
const IMAGES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".bmp": "image/bmp", ".ico": "image/x-icon", ".avif": "image/avif",
};
// Nomes que o Windows trata como aparelhos, em qualquer pasta e com qualquer extensão.
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\.|$)/i;

const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");
const isGit = (file) => file.split(/[\\/]/).some((part) => part.toLowerCase() === ".git");
// Os dois lados vêm do realpath, então a comparação pode ser exata.
const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

export default function (context) {
  const { UserError } = context;
  const refuse = () => new UserError("Este caminho fica fora da pasta do projeto.", 403);

  /** Divide o caminho relativo em nomes, recusando tudo que possa sair da pasta ou enganar o Windows. */
  function segments(relative) {
    if (typeof relative !== "string" || relative.length > 2000 || relative.includes("\0")) throw new UserError("Caminho inválido.");
    if (/^[\\/]/.test(relative) || /^[a-z]:/i.test(relative) || path.isAbsolute(relative)) throw refuse();
    const parts = relative.split(WIN ? /[\\/]/ : "/").filter((part) => part !== "" && part !== ".");
    for (const part of parts) {
      if (part === "..") throw refuse();
      // ":" abre fluxos escondidos; ponto e espaço no fim são ignorados pelo Windows (".git." é ".git").
      if (WIN && (/[\u0000-\u001f:*?"<>|]/.test(part) || /[. ]$/.test(part) || DEVICE.test(part))) {
        throw new UserError("Nome de arquivo que o Windows não aceita.");
      }
    }
    return parts;
  }

  async function rootOf(query) {
    const root = await context.rootFor(query);
    if (!root) throw new UserError("Esta conversa não tem uma pasta.", 404);
    return realpath(root).catch(() => {
      throw new UserError("A pasta do projeto não existe mais.", 404);
    });
  }

  /** O caminho de verdade (links e junções já seguidos), só se continuar dentro da pasta. `null` se não existe. */
  async function locate(root, parts) {
    let real;
    try {
      real = parts.length ? await realpath(path.join(root, ...parts)) : root;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw new UserError("Não consegui abrir este caminho.", 403);
    }
    if (!inside(root, real)) throw refuse();
    return real;
  }

  async function list(query) {
    const root = await rootOf(query);
    const parts = segments(query.get("dir") ?? "");
    const folder = await locate(root, parts);
    if (!folder) throw new UserError("Esta pasta não existe mais.", 404);
    const found = await readdir(folder, { withFileTypes: true }).catch(() => {
      throw new UserError("Não consegui abrir esta pasta.", 403);
    });
    const visible = found.filter((entry) => entry.name.toLowerCase() !== ".git");
    const rank = (entry) => (entry.isDirectory() ? 0 : 1);
    visible.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "pt-BR", { numeric: true }));
    const entries = await Promise.all(visible.slice(0, MAX_ENTRIES).map(async (entry) => {
      const item = { name: entry.name, path: [...parts, entry.name].join("/"), type: entry.isDirectory() ? "dir" : "file" };
      if (!entry.isSymbolicLink()) return item;
      try {
        const real = await realpath(path.join(folder, entry.name));
        if (!inside(root, real)) return { ...item, type: "outside" };
        return { ...item, type: (await stat(real)).isDirectory() ? "dir" : "file", link: true };
      } catch {
        return { ...item, type: "outside" };
      }
    }));
    // Atalhos para pasta aparecem junto das pastas.
    entries.sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1));
    return { entries, more: Math.max(0, visible.length - MAX_ENTRIES) };
  }

  /** Abre um arquivo comum para leitura e devolve o que `work` fizer com ele. */
  async function withFile(real, work) {
    // Um cano ou aparelho (Linux) travaria a abertura: conferir antes.
    if (!(await stat(real)).isFile()) throw new UserError("Isto não é um arquivo.");
    const handle = await open(real, "r").catch(() => {
      throw new UserError("Não consegui abrir este arquivo (sem permissão ou em uso).", 403);
    });
    try {
      return await work(handle, await handle.stat());
    } finally {
      await handle.close();
    }
  }

  const limitFor = (file) => (IMAGES[path.extname(file).toLowerCase()] ? MAX_IMAGE : MAX_TEXT);
  // Arquivo grande demais não é lido: a "versão" é o tamanho e a data.
  const bigVersion = (info) => `grande:${info.size}:${info.mtimeMs}`;

  function decode(bytes) {
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
    if (utf16) return { text: new TextDecoder(utf16).decode(bytes), readonly: "Este arquivo está em UTF-16: dá para ver, mas não para editar aqui." };
    if (bytes.includes(0)) return null;
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bom };
    } catch {
      return { text: new TextDecoder("windows-1252").decode(bytes), readonly: "Este arquivo não está em UTF-8: dá para ver, mas salvar estragaria os acentos." };
    }
  }

  async function read(query) {
    const root = await rootOf(query);
    const parts = segments(query.get("path") ?? "");
    const real = await locate(root, parts);
    if (!real) throw new UserError("Este arquivo não existe mais.", 404);
    const relative = parts.join("/");
    const mime = IMAGES[path.extname(real).toLowerCase()];
    return withFile(real, async (handle, info) => {
      const base = { path: relative, size: info.size };
      if (info.size > limitFor(real)) return { ...base, kind: "large", limit: limitFor(real), version: bigVersion(info) };
      const bytes = await handle.readFile();
      base.version = hash(bytes);
      if (mime) return { ...base, kind: "image", mime, data: bytes.toString("base64") };
      const decoded = decode(bytes);
      if (!decoded) return { ...base, kind: "binary" };
      const crlf = decoded.text.match(/\r\n/g)?.length ?? 0;
      const lf = (decoded.text.match(/\n/g)?.length ?? 0) - crlf;
      let readonly = decoded.readonly ?? null;
      if (isGit(real)) readonly = "Arquivos de dentro da pasta .git são só para ver.";
      else if (info.nlink > 1) readonly = "Este arquivo é o mesmo que existe em outro lugar (hard link): só para ver.";
      return {
        ...base,
        kind: "text",
        content: decoded.text.replace(/\r\n?/g, "\n"),
        eol: crlf > lf ? "crlf" : "lf",
        mixed: (crlf > 0 && lf > 0) || /\r(?!\n)/.test(decoded.text),
        bom: Boolean(decoded.bom),
        readonly,
      };
    });
  }

  async function status(query) {
    const root = await rootOf(query);
    const real = await locate(root, segments(query.get("path") ?? ""));
    if (!real || !(await stat(real)).isFile()) return { exists: false };
    return withFile(real, async (handle, info) => ({
      exists: true,
      version: info.size > limitFor(real) ? bigVersion(info) : hash(await handle.readFile()),
    }));
  }

  async function writeAll(handle, data) {
    let done = 0;
    while (done < data.length) done += (await handle.write(data, done, data.length - done, done)).bytesWritten;
    await handle.truncate(data.length);
  }

  /**
   * `version` é a do arquivo que a pessoa abriu. Se o disco mudou, nada é gravado e volta `conflict`.
   * `version: ""` recria um arquivo que foi apagado.
   */
  async function save({ sessionId, project, path: relative, content, version, eol, bom }) {
    if (typeof content !== "string" || typeof version !== "string") throw new UserError("Pedido inválido.");
    const query = new URLSearchParams(typeof sessionId === "string" ? { sessionId } : { project: String(project ?? "") });
    const root = await rootOf(query);
    const parts = segments(relative);
    if (!parts.length) throw new UserError("Escolha um arquivo.");
    const text = eol === "crlf" ? content.replace(/\r?\n/g, "\r\n") : content;
    const data = Buffer.from(`${bom ? "\uFEFF" : ""}${text}`, "utf8");
    if (data.length > MAX_TEXT) throw new UserError("Arquivo grande demais para salvar por aqui (limite de 2 MB).", 413);

    let real = await locate(root, parts);
    const creating = !real;
    if (creating) {
      if (version !== "") return { conflict: true, deleted: true };
      const parent = await locate(root, parts.slice(0, -1));
      if (!parent) throw new UserError("A pasta deste arquivo não existe mais.", 404);
      real = path.join(parent, parts.at(-1));
      // Um atalho quebrado neste nome criaria o arquivo onde ele aponta.
      if (await lstat(real).catch(() => null)) throw refuse();
    }
    if (isGit(real)) throw new UserError("A pasta .git guarda o histórico do projeto e não pode ser alterada por aqui.", 403);

    try {
      if (!creating && !(await stat(real)).isFile()) throw new UserError("Isto não é um arquivo.");
      const handle = await open(real, creating ? "wx" : "r+");
      try {
        if (!creating) {
          const info = await handle.stat();
          if (info.nlink > 1) throw new UserError("Este arquivo é o mesmo que existe em outro lugar (hard link): não salvo por aqui.", 403);
          if (info.size > MAX_TEXT) return { conflict: true, version: bigVersion(info) };
          const current = await handle.readFile();
          if (hash(current) !== version) return { conflict: true, version: hash(current) };
          const decoded = decode(current);
          if (!decoded || decoded.readonly) throw new UserError("Este arquivo não é um texto em UTF-8: não salvo por aqui.", 415);
        }
        await writeAll(handle, data);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (["EPERM", "EACCES", "EBUSY", "EROFS"].includes(error.code)) {
        throw new UserError("Não consegui salvar: o arquivo é somente leitura ou está em uso por outro programa.", 403);
      }
      if (error.code === "EEXIST") return { conflict: true, version: "" };
      throw error;
    }
    return { version: hash(data), size: data.length };
  }

  // Quando o Muse termina uma ação, o painel relê o que está mostrando.
  let timer;
  context.hub.observe(({ sessionId, method }) => {
    if (method !== "item/completed" && method !== "turn/completed") return;
    timer ??= setTimeout(() => {
      timer = undefined;
      context.emit({ type: "arquivos:mudou", sessionId });
    }, 500);
  });

  return {
    routes: {
      "GET /api/arquivos/lista": (_, query) => list(query),
      "GET /api/arquivos/ler": (_, query) => read(query),
      "GET /api/arquivos/estado": (_, query) => status(query),
      "POST /api/arquivos/salvar": (body) => save(body),
    },
    large: ["POST /api/arquivos/salvar"],
    close: async () => clearTimeout(timer),
  };
}
