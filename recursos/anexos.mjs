// As imagens enviadas, para aparecerem na mensagem. O Muse usa a imagem e guarda só o tipo dela
// (não há como pedir de volta), então a Musa fica com uma cópia no envio. Ficam em anexos/<conversa>/.
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

const TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE = /^[0-9a-f]{16}\.(png|jpg|gif|webp)$/;

export default function anexos(context) {
  const { hub, UserError } = context;
  const root = path.join(context.data, "anexos");
  const cache = new Map();

  const folder = (sessionId) => path.join(root, sessionId);

  /** `items`: o que cada mensagem já recebeu. `waiting`: enviadas cuja mensagem ainda não apareceu. */
  function index(sessionId) {
    if (!cache.has(sessionId)) {
      let saved = {};
      try {
        saved = JSON.parse(readFileSync(path.join(folder(sessionId), "index.json"), "utf8"));
      } catch {
        // conversa sem imagem guardada
      }
      cache.set(sessionId, { items: saved.items ?? {}, waiting: saved.waiting ?? {} });
    }
    return cache.get(sessionId);
  }

  const save = (sessionId) => writeFileSync(path.join(folder(sessionId), "index.json"), JSON.stringify(index(sessionId)));

  // Falhar aqui nunca pode derrubar o envio nem a conversa: a mensagem só fica sem a miniatura.
  const safely = (work) => {
    try {
      return work();
    } catch (error) {
      console.error("Imagens:", error.message);
      return undefined;
    }
  };

  hub.pictures = {
    /** Guarda as imagens de um envio; `images` já passaram pela conferência do muse.mjs. */
    add: (sessionId, turnId, images) => safely(() => {
      mkdirSync(folder(sessionId), { recursive: true });
      const names = images.map(({ mediaType, data }) => {
        const name = `${randomBytes(8).toString("hex")}.${TYPES[mediaType]}`;
        writeFileSync(path.join(folder(sessionId), name), Buffer.from(data, "base64"));
        return name;
      });
      (index(sessionId).waiting[turnId] ??= []).push(names);
      save(sessionId);
    }),

    /** Saiu da fila sem ser enviada. */
    forget: (sessionId, turnId) => safely(() => {
      const found = index(sessionId);
      if (!found.waiting[turnId]) return;
      for (const name of found.waiting[turnId].flat()) rmSync(path.join(folder(sessionId), name), { force: true });
      delete found.waiting[turnId];
      save(sessionId);
    }),

    /** Endereços das imagens desta mensagem. Na primeira vez, ela pega o envio mais antigo do turno. */
    of: (sessionId, item) => safely(() => {
      if (item.kind !== "userMessage" || !item.attachments?.length) return undefined;
      const found = index(sessionId);
      let names = found.items[item.itemId];
      if (!names) {
        const queue = found.waiting[item.turnId];
        if (!queue?.length) return undefined;
        names = found.items[item.itemId] = queue.shift();
        if (!queue.length) delete found.waiting[item.turnId];
        save(sessionId);
      }
      return names.map((name) => `/api/anexo?conversa=${sessionId}&arquivo=${name}`);
    }),

    /**
     * A ramificação mostra as mesmas imagens, e continua com elas se a original for apagada. Nela o Muse
     * dá ids novos às mensagens: o par é a ordem das que têm imagem.
     */
    copy: (from, sources, to, targets) => safely(() => {
      const original = index(from);
      sources.forEach((source, i) => {
        const names = original.items[source];
        if (!names || !targets[i]) return;
        mkdirSync(folder(to), { recursive: true });
        for (const name of names) copyFileSync(path.join(folder(from), name), path.join(folder(to), name));
        index(to).items[targets[i]] = names;
        save(to);
      });
    }),

    remove: (sessionId) => safely(() => {
      rmSync(folder(sessionId), { recursive: true, force: true });
      cache.delete(sessionId);
    }),
  };

  async function send(req, res, query) {
    const sessionId = query.get("conversa") ?? "";
    const name = query.get("arquivo") ?? "";
    if (!ID.test(sessionId) || !FILE.test(name)) throw new UserError("Imagem inválida.");
    const bytes = await readFile(path.join(folder(sessionId), name)).catch(() => null);
    if (!bytes) throw new UserError("Imagem não encontrada.", 404);
    const type = Object.keys(TYPES).find((key) => TYPES[key] === path.extname(name).slice(1));
    res.writeHead(200, {
      "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'",
      "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, max-age=86400",
    });
    res.end(bytes);
  }

  return { raw: { "GET /api/anexo": send } };
}
