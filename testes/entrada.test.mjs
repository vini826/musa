// Quem entra: abrir o endereço não dá acesso; só quem lê a chave da pasta de dados.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";
import { enter, entryUrl, isMine, readKey } from "../chave.mjs";
import { startApp, tempFolder } from "./apoio.mjs";

const PORT = 4491;
let app;
let key;
let other;

before(async () => {
  app = await startApp({ port: PORT });
  key = readKey(app.data);
  other = await tempFolder("outra-pessoa");
});

after(async () => {
  await app?.stop();
  await other?.remove();
});

const cookieFrom = async (address) => (await fetch(address, { redirect: "manual" })).headers.get("set-cookie");

test("abrir a página não entrega o cookie, e sem ele nada responde", async () => {
  assert.equal(await cookieFrom(`${app.url}/`), null);
  assert.equal((await fetch(`${app.url}/api/overview`)).status, 403);
});

test("ficha inventada, vencida, de outra porta ou de outra chave não entra", async () => {
  const later = Math.floor(Date.now() / 1000) + 60;
  const refused = [
    `${app.url}/entrar`,
    `${app.url}/entrar?ficha=${later}.${"0".repeat(64)}`,
    entryUrl(key, PORT, -1),
    entryUrl(key, PORT + 1).replace(`:${PORT + 1}`, `:${PORT}`),
    entryUrl(readKey(other.folder), PORT),
  ];
  for (const address of refused) assert.equal(await cookieFrom(address), null, address);
});

test("quem tem a chave entra e usa o programa", async () => {
  const cookie = await enter(key, PORT);
  assert.ok(cookie);
  assert.equal((await fetch(`${app.url}/api/overview`, { headers: { cookie } })).status, 200);
});

test("no Windows, o arquivo da chave não herda o acesso da pasta", { skip: process.platform !== "win32" && "só no Windows" }, () => {
  const rules = execFileSync("icacls", [path.join(app.data, "chave")], { encoding: "latin1" });
  assert.doesNotMatch(rules, /\(I\)|MuseSandbox/);
});

test("só reconhece como seu o servidor que conhece a chave", async () => {
  assert.equal(await isMine(key, PORT), true);
  assert.equal(await isMine(readKey(other.folder), PORT), false);
  assert.equal(await isMine(key, PORT + 1), false);
});
