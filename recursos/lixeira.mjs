// Apagar conversa. O Muse não tem comando para isso, mas cada conversa é uma pasta nos dados dele:
// tirando a pasta, ele mesmo a remove da lista. Ela vai para a lixeira da Musa, de onde dá para
// restaurar. Os arquivos da pasta de trabalho (projeto ou Documentos\Musa) não são tocados.
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { loadPrefs, setPref } from "../projects.mjs";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const museData = () => path.join(process.env.XDG_DATA_HOME || path.join(homedir(), ".local", "share"), "muse");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default function lixeira(context) {
  const { hub, UserError } = context;
  const trash = path.join(context.data, "lixeira");

  const names = (folder) => readdir(folder).catch(() => []);

  /** Pastas desta conversa, em relação aos dados do Muse. A primeira é o histórico. */
  async function partsOf(id) {
    const root = path.join(museData(), "sessions");
    let history = null;
    const views = [];
    for (const top of await names(root)) {
      if (top.startsWith(".msp-view-")) {
        if ((await names(path.join(root, top))).includes(id)) views.push(path.join("sessions", top, id));
      } else if (/^\d{4}$/.test(top)) {
        for (const month of await names(path.join(root, top))) {
          for (const day of await names(path.join(root, top, month))) {
            if ((await names(path.join(root, top, month, day))).includes(id)) history = path.join("sessions", top, month, day, id);
          }
        }
      }
    }
    return history ? [history, ...views] : [];
  }

  async function move(from, to) {
    await mkdir(path.dirname(to), { recursive: true });
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await rename(from, to);
      } catch (error) {
        // Outro disco: copia e só então apaga o original.
        if (error.code === "EXDEV") {
          await cp(from, to, { recursive: true, errorOnExist: true, force: false });
          return rm(from, { recursive: true, force: true });
        }
        if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
        if (attempt === 4) throw new UserError("Esta conversa está aberta em outro lugar (no terminal?). Feche lá e tente de novo.", 409);
        await sleep(300); // o Muse pode levar um instante para fechar os arquivos
      }
    }
  }

  const checked = (id) => {
    if (typeof id !== "string" || !ID.test(id)) throw new UserError("Conversa inválida.");
    return id.toLowerCase();
  };

  const info = async (id) => {
    try {
      return JSON.parse(await readFile(path.join(trash, id, "info.json"), "utf8"));
    } catch {
      return null;
    }
  };

  async function discard({ sessionId }) {
    const id = checked(sessionId);
    const parts = await partsOf(id);
    if (!parts.length) throw new UserError("Não encontrei os arquivos desta conversa.", 404);
    const listed = (await hub.listSessions()).find((s) => s.sessionId === id);
    const title = (await loadPrefs()).names[id] ?? listed?.title ?? "Conversa sem título";
    await hub.discard(id);
    const box = path.join(trash, id);
    await mkdir(box, { recursive: true });
    // Escrito antes de mover: se faltar luz no meio, o que já saiu do lugar ainda volta.
    await writeFile(path.join(box, "info.json"), JSON.stringify({ sessionId: id, title, folder: listed?.workspaceRoot ?? null, deletedAt: Date.now(), parts }, null, 2));
    try {
      await move(path.join(museData(), parts[0]), path.join(box, "0"));
    } catch (error) {
      await rm(box, { recursive: true, force: true });
      throw error;
    }
    for (let i = 1; i < parts.length; i += 1) {
      await move(path.join(museData(), parts[i]), path.join(box, String(i))).catch((error) => console.error("Lixeira:", error.message));
    }
    hub.hidden.add(id); // o Muse leva meio segundo para perceber
    await setPref(id, { pinned: false, archived: false });
    hub.emit({ type: "sessions" });
    return {};
  }

  async function restore({ sessionId }) {
    const id = checked(sessionId);
    const saved = await info(id);
    if (!saved) throw new UserError("Essa conversa não está mais na lixeira.", 404);
    const box = path.join(trash, id);
    const present = await names(box);
    for (const [i, part] of saved.parts.entries()) {
      // O destino tem de ser uma pasta desta conversa dentro de "sessions", e nada mais.
      const relative = path.normalize(String(part));
      if (!relative.startsWith(`sessions${path.sep}`) || path.basename(relative) !== id) continue;
      if (present.includes(String(i))) await move(path.join(box, String(i)), path.join(museData(), relative));
    }
    await rm(box, { recursive: true, force: true });
    hub.hidden.delete(id);
    // Responde quando o Muse já enxerga a conversa de volta (costuma levar meio segundo).
    for (let i = 0; i < 20 && !(await hub.listSessions()).some((s) => s.sessionId === id); i += 1) await sleep(200);
    hub.emit({ type: "sessions" });
    return {};
  }

  async function list() {
    const found = [];
    for (const id of await names(trash)) {
      const saved = ID.test(id) && await info(id);
      if (saved) found.push({ sessionId: id, title: saved.title, folder: saved.folder, deletedAt: saved.deletedAt });
    }
    return { conversas: found.sort((a, b) => b.deletedAt - a.deletedAt) };
  }

  /** Sem volta. `all`: a lixeira inteira. */
  async function purge({ sessionId, all }) {
    const ids = all === true ? (await names(trash)).filter((id) => ID.test(id)) : [checked(sessionId)];
    for (const id of ids) {
      await rm(path.join(trash, id), { recursive: true, force: true });
      hub.pictures?.remove(id);
    }
    return {};
  }

  return {
    routes: {
      "GET /api/lixeira": list,
      "POST /api/lixeira/apagar": discard,
      "POST /api/lixeira/restaurar": restore,
      "POST /api/lixeira/apagar-de-vez": purge,
    },
  };
}
