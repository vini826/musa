// Quem pode entrar no programa. Abrir o endereço não basta: é preciso provar que lê a chave guardada
// na pasta de dados da pessoa, que outra conta do computador não lê. Ver "Segurança" no README.
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";

export const dataFolder = () => process.env.MUSE_WEB_DATA || path.join(homedir(), ".muse-web");

const TICKET_SECONDS = 120; // o tempo de a janela abrir

/**
 * Deixa o arquivo só para a pessoa, o Windows e os administradores. A permissão herdada da pasta não basta:
 * o isolamento do Muse dá aos usuários dele acesso à pasta inteira do usuário.
 */
export function onlyMine(file) {
  if (process.platform !== "win32") return chmodSync(file, 0o600);
  const user = [process.env.USERDOMAIN, userInfo().username].filter(Boolean).join("\\");
  try {
    execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"),
      [file, "/inheritance:r", "/grant:r", `${user}:F`, "*S-1-5-18:F", "*S-1-5-32-544:F"], { stdio: "ignore", windowsHide: true });
  } catch {
    console.error(`Não consegui restringir quem lê ${file}. Outras contas deste computador podem alcançá-lo.`);
  }
}

/** A chave desta pessoa. Nasce na primeira vez e não muda; apagar o arquivo gera outra. */
export function readKey(folder = dataFolder()) {
  const file = path.join(folder, "chave");
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 50; i += 1) {
    try {
      // Nasce vazio e já restrito; a chave só é escrita depois.
      writeFileSync(file, "", { flag: "wx", mode: 0o600 });
      onlyMine(file);
      writeFileSync(file, randomBytes(32).toString("hex"));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const key = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(key)) return key;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // outro processo ainda está gravando
  }
  throw new Error(`O arquivo ${file} está estragado. Apague-o e abra de novo.`);
}

/** O primeiro campo separa os usos: a resposta de um nunca serve para outro. */
const sign = (key, ...parts) => createHmac("sha256", key).update(parts.join(":")).digest("hex");

export function same(a, b) {
  const [x, y] = [Buffer.from(a ?? ""), Buffer.from(b ?? "")];
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Endereço de entrada: vale por pouco tempo e só para esta porta. A chave em si nunca vai no endereço. */
export function entryUrl(key, port, seconds = TICKET_SECONDS) {
  const until = Math.floor(Date.now() / 1000) + seconds;
  return `http://127.0.0.1:${port}/entrar?ficha=${until}.${sign(key, "entrar", port, until)}`;
}

export function validTicket(key, port, ticket) {
  const [until, signature] = String(ticket ?? "").split(".");
  return Number(until) >= Date.now() / 1000 && same(signature, sign(key, "entrar", port, until));
}

/** A resposta que só um servidor com a mesma chave sabe dar. */
export const proof = (key, port, nonce) => (/^[0-9a-f]{32}$/.test(nonce ?? "") ? sign(key, "prova", port, nonce) : null);

/** Nesta porta está o programa desta pessoa? Antes disso, nada que dê acesso é mandado para lá. */
export async function isMine(key, port) {
  const nonce = randomBytes(16).toString("hex");
  try {
    const response = await fetch(`http://127.0.0.1:${port}/?prova=${nonce}`, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(1500) });
    return same(response.headers.get("x-muse-prova"), proof(key, port, nonce));
  } catch {
    return false; // porta fechada ou outro programa
  }
}

/** Entra como o navegador entra e devolve o cookie, ou null. Para o conector MCP e os testes. */
export async function enter(key, port) {
  const response = await fetch(entryUrl(key, port), { redirect: "manual", signal: AbortSignal.timeout(2000) });
  await response.arrayBuffer();
  return response.headers.get("set-cookie")?.split(";")[0] ?? null;
}
