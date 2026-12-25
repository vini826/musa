// Monta o "Musa.exe": o Electron com nome e ícone próprios, mais uma cópia do servidor e da tela.
// Uso: node montar.mjs <pasta de destino>. Não mexe na versão web instalada em ~/.muse-web/app.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NtExecutable, NtExecutableResource } from "pe-library";
import { Data, Resource } from "resedit";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const ELECTRON = path.join(HERE, "node_modules", "electron", "dist");
const PROGRAM = ["main.mjs", "menu.mjs", "servidor.mjs"];
const WEB = [
  "server.mjs", "chave.mjs", "muse.mjs", "projects.mjs", "workspace.mjs", "voice.mjs", "package.json", "package-lock.json",
  "voltar-versao.mjs", "public", "recursos", "mcp",
];

const target = process.argv[2] && path.resolve(process.argv[2]);
if (!target) throw new Error("Diga a pasta de destino.");
// "Muse Web.exe" é o nome antigo: a instalação de antes é substituída.
if (existsSync(target) && !["Musa.exe", "Muse Web.exe"].some((name) => existsSync(path.join(target, name)))) {
  throw new Error(`A pasta ${target} já existe e não é da Musa. Não vou substituir.`);
}
const { version } = JSON.parse(await readFile(path.join(HERE, "package.json"), "utf8"));

// Monta ao lado e só troca no fim: se algo falhar no meio, o programa instalado continua inteiro.
const fresh = `${target}-novo`;
const old = `${target}-antigo`;
await rm(fresh, { recursive: true, force: true });
await mkdir(fresh, { recursive: true });

const languages = new Set(["pt-BR.pak", "en-US.pak"]);
await cp(ELECTRON, fresh, {
  recursive: true,
  filter: (file) => path.basename(path.dirname(file)) !== "locales" || languages.has(path.basename(file)),
});
await rm(path.join(fresh, "resources", "default_app.asar"), { force: true });

const inside = path.join(fresh, "resources", "app");
const web = path.join(inside, "servidor");
await mkdir(web, { recursive: true });
for (const name of PROGRAM) await cp(path.join(HERE, name), path.join(inside, name));
for (const name of WEB) await cp(path.join(ROOT, name), path.join(web, name), { recursive: true });
// De onde veio esta cópia: a oficina (mudar o programa pelo Muse) parte daí.
await writeFile(path.join(web, "origem.json"), JSON.stringify({ pasta: path.resolve(ROOT), quando: new Date().toISOString() }));
await writeFile(path.join(inside, "package.json"), JSON.stringify({ name: "muse-web-programa", productName: "Musa", version, type: "module", main: "main.mjs" }));
execFileSync("npm ci --omit=dev --no-fund --no-audit --loglevel=error", { cwd: web, shell: true, stdio: "inherit" });

// Nome e ícone do próprio .exe: é o que a barra de tarefas e o Gerenciador de Tarefas mostram.
const exe = NtExecutable.from(await readFile(path.join(fresh, "electron.exe")), { ignoreCert: true });
const resources = NtExecutableResource.from(exe);
const icon = Data.IconFile.from(await readFile(path.join(ROOT, "public", "icon.ico")));
const [group] = Resource.IconGroupEntry.fromEntries(resources.entries);
Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon.icons.map((item) => item.data));
const [info] = Resource.VersionInfo.fromEntries(resources.entries);
const [major, minor, patch] = version.split(".").map(Number);
info.setFileVersion(major, minor, patch, 0);
info.setProductVersion(major, minor, patch, 0);
for (const lang of info.getAllLanguagesForStringValues()) {
  info.setStringValues(lang, {
    ProductName: "Musa", FileDescription: "Musa", InternalName: "Musa", OriginalFilename: "Musa.exe", CompanyName: "", LegalCopyright: "",
  });
}
info.outputToResourceEntries(resources.entries);
resources.outputResource(exe);
await writeFile(path.join(fresh, "Musa.exe"), Buffer.from(exe.generate()));
await rm(path.join(fresh, "electron.exe"));

await rm(old, { recursive: true, force: true });
if (existsSync(target)) {
  await rename(target, old).catch(() => {
    throw new Error("Não consegui trocar a versão instalada. Feche a Musa (ícone perto do relógio, Sair) e tente de novo.");
  });
}
await rename(fresh, target);
await rm(old, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
console.log(`Programa montado em ${target} (${(await readdir(target)).length} itens)`);
