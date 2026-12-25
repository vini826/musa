// Aprovar o plano, ramificar, conversa paralela e cópias separadas do projeto (git worktree).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";
import { forgetProject, loadPrefs, rememberProject, setPref } from "../projects.mjs";

// No Windows o programa é procurado primeiro na pasta atual: um git.exe largado no projeto rodaria
// no lugar do Git. Por isso o caminho completo, tirado do PATH (como em workspace.mjs).
const GIT = process.platform !== "win32" ? "git" : (process.env.PATH ?? "").split(path.delimiter)
  .filter((dir) => path.isAbsolute(dir))
  .map((dir) => path.join(dir, "git.exe"))
  .find((file) => existsSync(file));

export default async function (context) {
  const { hub, UserError } = context;
  const data = path.resolve(context.data);
  const COPIES = path.join(data, "copias"); // as pastas
  const INDEX = path.join(data, "copias.json");
  const SIDES = path.join(data, "paralelas.json");

  const readJson = async (file, fallback) => {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return fallback;
      throw new UserError(`Não consegui ler ${file}. Corrija ou apague o arquivo.`, 500);
    }
  };
  const writeJson = async (file, value) => {
    await mkdir(data, { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2));
  };

  // ---------- Git sem executar nada que venha do repositório ----------

  /** Roda o Git com os ganchos, o monitor de arquivos e o download automático desligados. */
  function run(root, args, config = []) {
    if (!GIT) throw new UserError("Não encontrei o Git neste computador.", 500);
    const settings = [
      ["core.fsmonitor", "false"], ["core.quotepath", "false"], ["core.hooksPath", devNull], ["core.longpaths", "true"], ...config,
    ];
    const env = {
      ...process.env,
      NoDefaultCurrentDirectoryInExePath: "1",
      GIT_ALLOW_PROTOCOL: "none",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: String(settings.length),
    };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
    settings.forEach(([key, value], i) => Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value }));
    return new Promise((resolve) => {
      execFile(GIT, args, { cwd: root, env, maxBuffer: 8 * 1024 * 1024, timeout: 120_000, windowsHide: true },
        (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr }));
    });
  }

  /**
   * A configuração do próprio repositório também pode mandar rodar programas: filtros de arquivo e,
   * no Git novo, ganchos declarados na configuração. Os do usuário (como o Git LFS) continuam.
   */
  async function defuse(root) {
    const { stdout } = await run(root, ["config", "--show-scope", "-z", "--get-regexp", "^(filter|hook)\\."]);
    const parts = stdout.split("\0");
    const found = new Set();
    for (let i = 0; i + 1 < parts.length; i += 2) {
      if (parts[i] !== "local" && parts[i] !== "worktree") continue;
      const key = parts[i + 1].split("\n", 1)[0];
      found.add(key.slice(0, key.lastIndexOf(".")));
    }
    return [...found].flatMap((section) => (section.startsWith("filter.")
      ? [["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]]
      : [["event", ""], ["enabled", "false"]]).map(([name, value]) => [`${section}.${name}`, value]));
  }

  const git = async (root, args) => run(root, args, await defuse(root));
  const output = async (root, args) => {
    const result = await git(root, args);
    return result.ok ? result.stdout.trim() : null;
  };
  const must = async (root, args, message) => {
    const result = await git(root, args);
    if (result.ok) return result.stdout;
    console.error("Git:", args[0], result.stderr.slice(0, 500));
    const reason = result.stderr.trim().split("\n").find((line) => /^(fatal|error):/.test(line));
    throw new UserError(reason ? `${message} O Git disse: ${reason.slice(0, 200)}` : message);
  };

  const rootOf = (body) => context.rootFor(new URLSearchParams(
    body?.sessionId ? { sessionId: String(body.sessionId) } : { project: String(body?.project ?? "") }));

  // Uma operação de cada vez: duas criações juntas disputariam o mesmo nome.
  let chain = Promise.resolve();
  const oneAtATime = (work) => {
    const result = chain.then(work);
    chain = result.catch(() => {});
    return result;
  };

  // ---------- cópias separadas (worktrees) ----------

  const loadCopies = async () => (await readJson(INDEX, { copies: [] })).copies;
  const saveCopies = (copies) => writeJson(INDEX, { copies });

  async function createCopy(body) {
    const folder = await rootOf(body);
    if (!folder) throw new UserError("Escolha a pasta do projeto primeiro.");
    const [top, prefix] = [await output(folder, ["rev-parse", "--show-toplevel"]), await output(folder, ["rev-parse", "--show-prefix"])];
    if (!top) throw new UserError("Esta pasta não usa Git, então não dá para fazer uma cópia separada.");
    const repo = path.resolve(top);
    const base = await output(repo, ["rev-parse", "--verify", "-q", "HEAD"]);
    if (!base) throw new UserError("O projeto ainda não tem nenhum commit. Salve um commit antes de criar a cópia.");
    // Cópia de uma cópia entra no grupo do projeto original.
    const copies = await loadCopies();
    const origin = copies.find((c) => path.resolve(c.root) === repo)?.repo ?? repo;
    const name = path.basename(origin).replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 40) || "projeto";
    const group = path.join(COPIES, createHash("sha256").update(origin.toLowerCase()).digest("hex").slice(0, 8));

    let number = 1;
    let root;
    let branch;
    for (;; number += 1) {
      root = path.join(group, `${name}-copia-${number}`);
      branch = `muse/${name}-copia-${number}`.replace(/\.{2,}|\.lock$|\.$/g, "-");
      if (!existsSync(root) && (await output(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`])) === null) break;
      if (number > 99) throw new UserError("Há cópias demais deste projeto. Apague algumas.");
    }
    await mkdir(group, { recursive: true });
    await must(repo, ["worktree", "add", "-b", branch, root, base], "Não consegui criar a cópia.");

    const inside = path.join(root, prefix ?? "");
    const project = await rememberProject(existsSync(inside) ? inside : root);
    const copy = { id: `${path.basename(group)}-${number}`, name: `${name}-copia-${number}`, repo: origin, root, project, branch, base, createdAt: new Date().toISOString() };
    await saveCopies([...copies.filter((c) => c.id !== copy.id), copy]);
    const pending = ((await output(repo, ["status", "--porcelain"])) ?? "").split("\n").filter(Boolean).length;
    return { copy, pending };
  }

  /** O que se perderia ao apagar: alterações sem commit, commits soltos e arquivos que o Git ignora. */
  async function inspectCopy(copy) {
    if (!existsSync(copy.root)) return { exists: false, changed: 0, ignored: 0, loose: 0, commits: 0, branch: copy.branch };
    const status = await git(copy.root, ["status", "--porcelain", "--ignored", "--untracked-files=normal", "--ignore-submodules=none"]);
    const lines = status.stdout.split("\n").filter(Boolean);
    const count = async (args) => Number((await output(copy.root, ["rev-list", "--count", ...args])) ?? NaN);
    return {
      exists: true,
      readable: status.ok,
      changed: lines.filter((line) => !line.startsWith("!!")).length,
      ignored: lines.filter((line) => line.startsWith("!!")).length,
      // Commits que nenhum branch guarda (HEAD solto): sumiriam junto com a pasta.
      loose: await count(["HEAD", "--not", "--branches", "--remotes", "--tags"]),
      commits: await count([`${copy.base}..HEAD`]),
      branch: (await output(copy.root, ["branch", "--show-current"])) || null,
    };
  }

  async function listCopies() {
    const copies = await loadCopies();
    return { copies: await Promise.all(copies.map(async (copy) => ({ ...copy, ...(await inspectCopy(copy)) }))) };
  }

  async function removeCopy({ id }) {
    const copies = await loadCopies();
    const copy = copies.find((c) => c.id === id);
    if (!copy) throw new UserError("Essa cópia não está mais na lista.", 404);
    let kept = null;
    if (existsSync(copy.root)) {
      // Só apaga o que está mesmo dentro da pasta das cópias, mesmo que o índice tenha sido alterado.
      const relative = path.relative(await realpath(COPIES), await realpath(copy.root));
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new UserError("Esta pasta não é uma cópia feita pela Musa.");
      if (hub.busyIn(copy.root)) throw new UserError("O Muse está trabalhando nesta cópia. Espere terminar ou pare com Esc.", 409);
      const state = await inspectCopy(copy);
      if (!state.readable) throw new UserError("Não consegui conferir se há trabalho não salvo nesta cópia, então não apaguei.", 409);
      if (state.changed) {
        throw new UserError(`Não apaguei: há ${state.changed} ${state.changed === 1 ? "alteração" : "alterações"} sem commit nesta cópia. Peça ao Muse para fazer o commit (ou descarte as mudanças) e tente de novo.`, 409);
      }
      if (state.loose !== 0) throw new UserError("Não apaguei: há commits nesta cópia que não estão em nenhum branch. Peça ao Muse para criar um branch com eles e tente de novo.", 409);
    }
    // Sem --force: o próprio Git recusa se algo mudou nesse meio tempo. Os commits ficam no branch.
    const removed = await git(copy.repo, ["worktree", "remove", copy.root]);
    if (!removed.ok && existsSync(copy.root)) {
      console.error("Git: worktree remove", removed.stderr.slice(0, 500));
      throw new UserError("Não consegui apagar a pasta. Feche programas que estejam com ela aberta e tente de novo.", 409);
    }
    // Branch sem commit novo não guarda nada; com commit, fica. O `-d` recusa apagar trabalho não juntado.
    if ((await output(copy.repo, ["rev-list", "--count", `${copy.base}..refs/heads/${copy.branch}`])) === "0") {
      await git(copy.repo, ["branch", "-d", copy.branch]);
    }
    if ((await output(copy.repo, ["rev-parse", "--verify", "-q", `refs/heads/${copy.branch}`])) !== null) kept = copy.branch;
    await forgetProject(copy.project);
    await saveCopies(copies.filter((c) => c.id !== id));
    return { kept };
  }

  // ---------- conversas ----------

  for (const id of (await readJson(SIDES, { ids: [] }).catch(() => ({ ids: [] }))).ids) hub.hidden.add(id);

  async function branch({ sessionId }) {
    const source = hub.view(sessionId);
    const prefs = await loadPrefs();
    const first = source.items.find((i) => i.kind === "userMessage");
    const title = prefs.names[sessionId] ?? source.meta.title ?? first?.displayText ?? "Conversa";
    const view = await hub.fork(sessionId);
    await setPref(view.sessionId, { name: `${title.slice(0, 100)} (ramificação)` });
    return { sessionId: view.sessionId };
  }

  async function side({ sessionId }) {
    const view = await hub.sideChat(sessionId);
    await writeJson(SIDES, { ids: [...hub.hidden].slice(-500) });
    return view;
  }

  async function runPlan({ sessionId }) {
    const { meta } = hub.view(sessionId);
    if (meta.approvalMode !== "plan") throw new UserError("Esta conversa não está no modo plano.", 409);
    await hub.settings({ sessionId, approvalMode: "promptUnmatched" });
    await hub.send(sessionId, { text: "Plano aprovado. Pode executar." });
    return {};
  }

  return {
    routes: {
      "POST /api/conversas/executar-plano": runPlan,
      "POST /api/conversas/ramificar": branch,
      "POST /api/conversas/paralela": side,
      "GET /api/conversas/copias": () => listCopies(),
      "POST /api/conversas/copias/criar": (body) => oneAtATime(() => createCopy(body)),
      "POST /api/conversas/copias/apagar": (body) => oneAtATime(() => removeCopy(body)),
    },
  };
}
