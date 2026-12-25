// Projetos (pastas) que aparecem na barra lateral, as pastas das conversas sem projeto e o navegador de pastas.
import { mkdir, readFile, readdir, realpath, rmdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { UserError } from "./muse.mjs";

const DATA = process.env.MUSE_WEB_DATA || path.join(homedir(), ".muse-web");
const FILE = path.join(DATA, "projects.json");
const PREFS = path.join(DATA, "conversas.json");

// Fixar, arquivar e renomear ficam só aqui: o Muse não tem os dois primeiros e, no Windows, não renomeia.
export async function loadPrefs() {
  try {
    const data = JSON.parse(await readFile(PREFS, "utf8"));
    return { pinned: data.pinned ?? [], archived: data.archived ?? [], names: data.names ?? {} };
  } catch {
    return { pinned: [], archived: [], names: {} };
  }
}

export async function setPref(sessionId, changes) {
  if (typeof sessionId !== "string") throw new UserError("Conversa inválida.");
  const prefs = await loadPrefs();
  for (const key of ["pinned", "archived"]) {
    if (changes[key] === undefined) continue;
    prefs[key] = prefs[key].filter((id) => id !== sessionId);
    if (changes[key]) prefs[key].push(sessionId);
  }
  if (changes.name !== undefined) {
    if (typeof changes.name !== "string") throw new UserError("Nome inválido.");
    const name = changes.name.trim().slice(0, 120);
    if (name) prefs.names[sessionId] = name;
    else delete prefs.names[sessionId];
  }
  await mkdir(DATA, { recursive: true });
  await writeFile(PREFS, JSON.stringify(prefs, null, 2));
  return prefs;
}

const sameFolder = (a, b) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

async function load() {
  try {
    const data = JSON.parse(await readFile(FILE, "utf8"));
    return { added: data.added ?? [], hidden: data.hidden ?? [] };
  } catch (error) {
    if (error.code === "ENOENT") return { added: [], hidden: [] };
    throw new UserError(`Não consegui ler a lista de projetos em ${FILE}. Corrija ou apague o arquivo.`, 500);
  }
}

async function save(data) {
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(data, null, 2));
}

export async function resolveFolder(folder) {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) {
    throw new UserError("Informe o caminho completo da pasta, por exemplo C:\\Projetos\\site.");
  }
  try {
    const real = await realpath(folder);
    if ((await stat(real)).isDirectory()) return real;
  } catch {
    // cai no erro abaixo
  }
  throw new UserError(`A pasta não existe ou não pode ser aberta: ${folder}`);
}

// ---------- conversas sem pasta ----------
// Cada uma ganha a própria pasta em Documentos\Musa\<data e hora>. Elas não são projetos.

const NO_FOLDERS = path.join(DATA, "sem-pasta.json");
const NO_FOLDER_NAME = /^\d{4}-\d{2}-\d{2} \d{4}( \(\d+\))?$/;
let documents;

/** A pasta Documentos de verdade: no Windows ela pode ter sido levada para o OneDrive ou outro disco. */
export function documentsFolder() {
  const usual = path.join(homedir(), "Documents");
  if (process.platform !== "win32") return Promise.resolve(usual);
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')";
  documents ??= new Promise((resolve) => {
    execFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", script],
      { cwd: homedir(), timeout: 20_000, windowsHide: true }, (error, stdout) => {
        const found = error ? "" : stdout.trim();
        if (path.isAbsolute(found)) return resolve(found);
        documents = undefined; // falhou agora: pergunta de novo na próxima vez
        resolve(usual);
      });
  });
  return documents;
}

/** Com MUSE_WEB_DATA (testes), tudo fica dentro dela: nada é criado nos Documentos de verdade. */
export async function noFolderBase() {
  if (process.env.MUSE_WEB_DATA) return path.resolve(process.env.MUSE_WEB_DATA, "Musa");
  return path.join(await documentsFolder(), "Musa");
}

async function loadNoFolders() {
  try {
    return JSON.parse(await readFile(NO_FOLDERS, "utf8")).folders ?? [];
  } catch {
    return []; // o nome e o lugar da pasta ainda identificam a conversa
  }
}

// Uma gravação de cada vez, para duas conversas criadas juntas não se apagarem.
let writing = Promise.resolve();
function changeNoFolders(change) {
  writing = writing.catch(() => {}).then(async () => {
    const folders = change(await loadNoFolders());
    await mkdir(DATA, { recursive: true });
    await writeFile(NO_FOLDERS, JSON.stringify({ folders }, null, 2));
  });
  return writing;
}

/** Cria a pasta de uma conversa sem projeto. */
export async function createNoFolder(now = new Date()) {
  const base = await noFolderBase();
  const two = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
  try {
    await mkdir(base, { recursive: true });
    for (let n = 1; n <= 200; n += 1) {
      const folder = path.join(base, n === 1 ? stamp : `${stamp} (${n})`);
      try {
        await mkdir(folder); // falha se já existe: nunca reaproveita a pasta de outra conversa
      } catch (error) {
        if (error.code === "EEXIST") continue;
        throw error;
      }
      const real = await realpath(folder);
      await changeNoFolders((folders) => [...folders, real]);
      return real;
    }
  } catch (error) {
    console.error("Conversa sem pasta:", error.message);
  }
  throw new UserError(`Não consegui criar a pasta da conversa em ${base}. Escolha uma pasta de projeto ou confira se o Windows deixa programas gravarem em Documentos.`, 500);
}

/** A conversa não chegou a começar: tira a pasta, só se ainda estiver vazia. */
export async function discardNoFolder(folder) {
  try {
    await rmdir(folder);
    await changeNoFolders((folders) => folders.filter((p) => !sameFolder(p, folder)));
  } catch (error) {
    console.error("Conversa sem pasta:", error.message);
  }
}

/** Devolve a função que diz, entre estas pastas, quais são de conversa sem projeto. */
export async function noFolderTest(candidates) {
  const made = await loadNoFolders();
  const known = (folder) => made.some((p) => sameFolder(p, folder));
  // Só pergunta onde ficam os Documentos se alguma pasta tiver cara de pasta de conversa.
  const lookalike = (folder) => NO_FOLDER_NAME.test(path.basename(folder));
  const base = candidates.some((folder) => folder && !known(folder) && lookalike(folder)) ? await noFolderBase() : null;
  return (folder) => Boolean(folder)
    && (known(folder) || (base !== null && lookalike(folder) && sameFolder(path.dirname(folder), base)));
}

/** Marca as conversas sem pasta (`noFolder`) e devolve as pastas delas, para a tela reconhecer. */
export async function markNoFolders(sessions) {
  const test = await noFolderTest(sessions.map((s) => s.workspaceRoot));
  for (const session of sessions) session.noFolder = test(session.workspaceRoot);
  return [...await loadNoFolders(), ...sessions.filter((s) => s.noFolder).map((s) => s.workspaceRoot)];
}

// ---------- lista de projetos ----------

export async function rememberProject(folder) {
  const real = await resolveFolder(folder);
  if ((await noFolderTest([real]))(real)) return real;
  const data = await load();
  data.hidden = data.hidden.filter((p) => !sameFolder(p, real));
  if (!data.added.some((p) => sameFolder(p, real))) data.added.push(real);
  await save(data);
  return real;
}

/** A pessoa escolhendo uma pasta para a lista. */
export async function addProject(folder) {
  const real = await resolveFolder(folder);
  if ((await noFolderTest([real]))(real)) {
    throw new UserError("Essa pasta é de uma conversa sem pasta. Abra a conversa em “Sem pasta”, na barra lateral, ou escolha outra pasta.");
  }
  return rememberProject(real);
}

// Só tira da barra lateral: não apaga a pasta nem as conversas.
export async function forgetProject(folder) {
  if (typeof folder !== "string") throw new UserError("Projeto inválido.");
  const data = await load();
  data.added = data.added.filter((p) => !sameFolder(p, folder));
  if (!data.hidden.some((p) => sameFolder(p, folder))) data.hidden.push(folder);
  await save(data);
}

export async function listProjects(sessions) {
  const { added, hidden } = await load();
  const found = [];
  const loose = await noFolderTest([...sessions.map((s) => s.workspaceRoot), ...added]);
  const add = (folder) => {
    if (!folder || loose(folder) || hidden.some((p) => sameFolder(p, folder))) return;
    if (!found.some((p) => sameFolder(p, folder))) found.push(folder);
  };
  for (const { workspaceRoot } of sessions) if (workspaceRoot && existsSync(workspaceRoot)) add(workspaceRoot);
  added.forEach(add);
  return found.map((folder) => ({
    path: folder,
    name: path.basename(folder) || folder,
    exists: existsSync(folder),
  }));
}

export async function browse(folder) {
  if (folder === "drives" && process.platform === "win32") {
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`);
    return {
      path: "",
      parent: null,
      folders: letters.filter((d) => existsSync(d)).map((d) => ({ name: d, path: d })),
    };
  }
  const current = await resolveFolder(folder || homedir());
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    throw new UserError(`Sem permissão para abrir ${current}.`);
  }
  const up = path.dirname(current);
  const top = process.platform === "win32" ? "drives" : null;
  return {
    path: current,
    parent: up === current ? top : up,
    folders: entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$"))
      .map((e) => ({ name: e.name, path: path.join(current, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true })),
  };
}
