// Voz: o navegador manda um WAV e o `muse voice transcribe` devolve o texto.
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findMuse, UserError } from "./muse.mjs";

// O programa pode ter sido aberto antes de o FFmpeg entrar no PATH. Procura também onde o winget o deixa.
function wingetFolders(local) {
  const winget = path.join(local, "Microsoft", "WinGet");
  const folders = [path.join(winget, "Links")];
  try {
    for (const name of readdirSync(path.join(winget, "Packages"))) {
      if (!name.startsWith("Gyan.FFmpeg")) continue;
      for (const version of readdirSync(path.join(winget, "Packages", name))) {
        folders.push(path.join(winget, "Packages", name, version, "bin"));
      }
    }
  } catch {
    // sem pacotes do winget: vale só o PATH
  }
  return folders;
}

function environment() {
  const env = { ...process.env };
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    const key = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "Path";
    env[key] = [env[key] ?? "", ...wingetFolders(env.LOCALAPPDATA)].join(";");
  }
  return env;
}

export async function transcribe(audio) {
  if (audio.length < 1000 || audio.subarray(0, 4).toString("latin1") !== "RIFF") {
    throw new UserError("O áudio veio vazio ou em um formato inesperado.");
  }
  const folder = await mkdtemp(path.join(tmpdir(), "muse-web-voz-"));
  try {
    const file = path.join(folder, "fala.wav");
    await writeFile(file, audio);
    const text = await new Promise((resolve, reject) => {
      execFile(
        findMuse() ?? "muse",
        ["voice", "transcribe", file],
        { env: environment(), timeout: 90_000, maxBuffer: 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout)),
      );
    }).catch((error) => {
      if (/no words heard/i.test(error.message)) return ""; // só silêncio ou ruído
      console.error("Transcrição:", error.message);
      if (/audio decoder|ffmpeg/i.test(error.message)) {
        throw new UserError("Falta o FFmpeg para a voz. Instale com: winget install Gyan.FFmpeg.Essentials", 501);
      }
      throw new UserError("O Muse não conseguiu transcrever o áudio. Tente de novo.", 502);
    });
    return { text: text.trim() };
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
