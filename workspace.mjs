// Olha a pasta do projeto: branch, alterações (Git) e busca de arquivos para o "@". Só lê.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";

const MAX_UNTRACKED = 40;
const MAX_FILE = 200 * 1024;
const MAX_WALK = 6000;
const SKIP = new Set(["node_modules", "dist", "build", "target", "vendor", "__pycache__"]);

// Olhar uma pasta não pode executar nada que venha dela.
// No Windows o programa é procurado primeiro na pasta atual: um git.exe largado no projeto rodaria
// no lugar do Git. Por isso o caminho completo, tirado do PATH.
const GIT = process.platform !== "win32" ? "git" : (process.env.PATH ?? "").split(path.delimiter)
  .filter((dir) => path.isAbsolute(dir))
  .map((dir) => path.join(dir, "git.exe"))
  .find((file) => existsSync(file));

// A configuração de um repositório também pode mandar o Git rodar programas (monitor de arquivos,
// hooks, filtros, download sob demanda). Vai por variável de ambiente, que aceita qualquer nome de chave.
function git(root, args, config = []) {
  if (!GIT) return Promise.resolve(null);
  const settings = [["core.fsmonitor", "false"], ["core.quotepath", "false"], ["core.hooksPath", devNull], ...config];
  const env = {
    ...process.env,
    NoDefaultCurrentDirectoryInExePath: "1",
    GIT_ALLOW_PROTOCOL: "none",
    GIT_NO_LAZY_FETCH: "1",
    GIT_CONFIG_COUNT: String(settings.length),
  };
  settings.forEach(([key, value], i) => Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value }));
  return new Promise((resolve) => {
    execFile(GIT, ["--no-optional-locks", ...args],
      { cwd: root, env, maxBuffer: 8 * 1024 * 1024, timeout: 15_000, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout));
  });
}

/** Anula os filtros definidos pelo próprio repositório. Os do usuário (como o Git LFS) continuam. */
async function withoutRepoFilters(root) {
  const parts = ((await git(root, ["config", "--show-scope", "-z", "--get-regexp", "^filter\\."])) ?? "").split("\0");
  const names = new Set();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== "local" && parts[i] !== "worktree") continue;
    const key = parts[i + 1].split("\n", 1)[0];
    names.add(key.slice("filter.".length, key.lastIndexOf(".")));
  }
  return [...names].flatMap((name) => [["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]]
    .map(([setting, value]) => [`filter.${name}.${setting}`, value]));
}

function parseDiff(text) {
  const files = [];
  let file;
  let hunk;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = { path: line.slice(line.indexOf(" b/") + 3), added: 0, removed: 0, hunks: [] };
      files.push(file);
      hunk = undefined;
    } else if (!file) continue;
    else if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNo = Number(match?.[1] ?? 0);
      newNo = Number(match?.[2] ?? 0);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
    } else if (!hunk) {
      if (line.startsWith("Binary files")) file.binary = true;
    } else if (line.startsWith("+")) {
      file.added += 1;
      hunk.lines.push({ type: "add", new: newNo++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      file.removed += 1;
      hunk.lines.push({ type: "del", old: oldNo++, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ type: "same", old: oldNo++, new: newNo++, text: line.slice(1) });
    }
  }
  return files;
}

async function untracked(root) {
  const out = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const names = (out ?? "").split("\0").filter(Boolean);
  const inside = path.join(await realpath(root).catch(() => root), path.sep);
  const files = await Promise.all(names.slice(0, MAX_UNTRACKED).map(async (name) => {
    const file = { path: name, added: 0, removed: 0, hunks: [], isNew: true };
    try {
      const full = path.join(root, name);
      const info = await lstat(full); // um atalho (link) poderia apontar para fora da pasta: não seguir
      if (!info.isFile() || info.size > MAX_FILE || !(await realpath(full)).startsWith(inside)) return { ...file, binary: true };
      const content = await readFile(full);
      if (content.includes(0)) return { ...file, binary: true };
      const lines = content.toString("utf8").replace(/\n$/, "").split("\n");
      file.added = lines.length;
      file.hunks = [{ header: "Arquivo novo", lines: lines.map((text, i) => ({ type: "add", new: i + 1, text })) }];
    } catch {
      file.binary = true;
    }
    return file;
  }));
  return { files, more: Math.max(0, names.length - MAX_UNTRACKED) };
}

export async function inspect(root) {
  const instructions = ["AGENTS.md", "CLAUDE.md"].filter((name) => existsSync(path.join(root, name)));
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside?.trim() !== "true") return { root, git: false, branch: null, files: [], more: 0, instructions };
  const branch = (await git(root, ["branch", "--show-current"]))?.trim() || null;
  const hasCommit = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"])) !== null;
  const diff = await git(root, [
    "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--relative",
    ...(hasCommit ? ["HEAD"] : ["--cached"]), "--",
  ], await withoutRepoFilters(root));
  const fresh = await untracked(root);
  return { root, git: true, branch, files: [...parseDiff(diff ?? ""), ...fresh.files], more: fresh.more, instructions };
}

async function walk(root) {
  const found = [];
  const queue = [""];
  while (queue.length && found.length < MAX_WALK) {
    const dir = queue.shift();
    let entries;
    try {
      entries = await readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) queue.push(name);
      else found.push(name);
    }
  }
  return found;
}

export async function searchFiles(root, query) {
  const listed = await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  const all = listed === null ? await walk(root) : listed.split("\0").filter(Boolean);
  const wanted = query.toLowerCase();
  const rank = (name) => {
    const base = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
    if (base.startsWith(wanted)) return 0;
    if (base.includes(wanted)) return 1;
    return 2;
  };
  const ranked = all
    .filter((name) => name.toLowerCase().includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length);
  // Um atalho de pasta (junção) no projeto não pode listar o que está fora dele.
  const base = await realpath(root).catch(() => root);
  const inside = path.join(base, path.sep);
  const found = [];
  for (const name of ranked) {
    const real = await realpath(path.join(root, name)).catch(() => null);
    if (real?.startsWith(inside)) found.push(name);
    if (found.length === 30) break;
  }
  return found;
}
