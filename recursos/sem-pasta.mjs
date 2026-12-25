// Conversas sem pasta de projeto: abre no Explorador a pasta dos arquivos da própria conversa, ou a
// pasta onde todas elas ficam (só para ver: a tela não escolhe caminho nenhum).
import { realpath, stat } from "node:fs/promises";
import { noFolderBase, noFolderTest } from "../projects.mjs";
import { launchSystem } from "./biblioteca.mjs";

export default function semPasta(context, { launch = launchSystem } = {}) {
  const { UserError } = context;

  async function open({ sessionId }) {
    if (typeof sessionId !== "string" || !sessionId) throw new UserError("Conversa inválida.");
    // A pasta vem só da conversa aberta: do navegador não chega caminho nenhum.
    const root = await context.rootFor(new URLSearchParams({ sessionId }));
    if (!(await noFolderTest([root]))(root)) throw new UserError("Esta conversa fica numa pasta de projeto.", 409);
    const real = await realpath(root).catch(() => null);
    // Só pasta: "abrir" um arquivo no Explorador o executaria.
    if (!real || !(await stat(real)).isDirectory()) throw new UserError("A pasta desta conversa não existe mais.", 404);
    launch("abrir", real);
    return {};
  }

  async function openBase() {
    const real = await realpath(await noFolderBase()).catch(() => null);
    if (!real || !(await stat(real)).isDirectory()) {
      throw new UserError("Esta pasta ainda não existe: ela nasce com a primeira conversa sem pasta.", 404);
    }
    launch("abrir", real);
    return {};
  }

  return {
    routes: {
      "GET /api/sem-pasta/onde": async () => ({ pasta: await noFolderBase() }),
      "POST /api/sem-pasta/abrir": open,
      "POST /api/sem-pasta/abrir-base": openBase,
    },
  };
}
