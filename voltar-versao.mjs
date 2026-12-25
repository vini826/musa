// Desfaz a última mudança instalada pela oficina (recursos/atualizacao.mjs), mesmo que a versão nova esteja
// quebrada: só usa o Node e não importa nada do programa. A instalação por essa via nunca troca este arquivo.
// Uso: node voltar-versao.mjs [pasta da instalação]  (sem nada, vale a pasta onde este arquivo está)
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const versionsFolder = (env = process.env) =>
  env.MUSE_WEB_VERSOES || path.join(env.MUSE_WEB_DATA || path.join(homedir(), ".muse-web"), "versoes");

export const hashOf = (content) => (content === null ? null : createHash("sha256").update(content).digest("hex"));
export const readOrNull = (file) => readFile(file).catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

const same = (a, b) => {
  const plain = (folder) => {
    let real = path.resolve(folder);
    try {
      real = realpathSync(real);
    } catch {
      // pasta que não existe mais: compara o caminho escrito
    }
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return plain(a) === plain(b);
};

/** O instalador regrava origem.json: se mudou, a instalação é outra e as versões guardadas não valem mais. */
export const stampOf = async (folder) => hashOf(await readOrNull(path.join(folder, "origem.json")));

/** Um caminho guardado na versão, sempre dentro da pasta. */
export function inside(folder, name) {
  const file = path.resolve(folder, name);
  const relative = path.relative(folder, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Caminho inválido: ${name}`);
  return file;
}

/** Grava ao lado e troca no fim, para nunca sobrar arquivo pela metade. */
export async function replaceFile(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const fresh = `${file}.novo`;
  await writeFile(fresh, content);
  for (let i = 0; ; i += 1) {
    try {
      return await rename(fresh, file);
    } catch (error) {
      // O antivírus costuma segurar o arquivo por um instante.
      if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

/** As versões guardadas, da mais nova para a mais antiga. Com `instalacao`, só as daquela pasta. */
export async function listVersions(folder, instalacao) {
  const names = await readdir(folder).catch(() => []);
  const found = [];
  for (const id of names.filter((name) => !name.startsWith(".")).sort().reverse()) {
    try {
      const record = JSON.parse(await readFile(path.join(folder, id, "versao.json"), "utf8"));
      if (!instalacao || same(record.instalacao, instalacao)) found.push({ ...record, id });
    } catch {
      // pasta que não é uma versão
    }
  }
  return found;
}

export const saveVersion = (folder, { id, ...record }) =>
  replaceFile(path.join(folder, id, "versao.json"), JSON.stringify(record, null, 2));

/** Devolve os arquivos ao que eram antes da última mudança. Pode ser rodado de novo se parar no meio. */
export async function undoLast({ folder = versionsFolder(), instalacao } = {}) {
  const record = (await listVersions(folder, instalacao)).find((version) => !version.desfeita);
  if (!record) throw new Error("Não há versão anterior guardada para voltar.");
  const changed = () => new Error("O programa foi atualizado depois dessa mudança, então não há o que desfazer. Nada foi alterado.");
  if ((await stampOf(record.instalacao)) !== record.carimbo) throw changed();

  const steps = [];
  for (const { caminho, antes, depois } of record.arquivos) {
    const file = inside(record.instalacao, caminho);
    const now = hashOf(await readOrNull(file));
    if (now === antes) continue;
    if (now !== depois) throw changed();
    let content = null;
    if (antes !== null) {
      content = await readOrNull(inside(path.join(folder, record.id, "antes"), caminho));
      if (hashOf(content) !== antes) throw new Error(`A cópia guardada de ${caminho} está estragada. Rode o instalador de novo.`);
    }
    steps.push({ file, content });
  }
  // Tudo conferido: só agora mexe na instalação.
  for (const { file, content } of steps) {
    if (content === null) await rm(file, { force: true });
    else await replaceFile(file, content);
  }
  record.desfeita = new Date().toISOString();
  await saveVersion(folder, record);
  return record;
}

const direct = () => {
  try {
    return Boolean(process.argv[1]) && same(process.argv[1], fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (direct()) {
  try {
    const instalacao = process.argv[2] ?? path.dirname(fileURLToPath(import.meta.url));
    const record = await undoLast({ instalacao });
    console.log(`Pronto: a Musa voltou à versão de antes de ${new Date(record.quando).toLocaleString("pt-BR")}.`);
    console.log("Feche a Musa (ícone perto do relógio, Sair, ou a janela \"Muse Web\") e abra de novo.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
