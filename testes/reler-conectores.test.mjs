// O `muse serve` lê os conectores só quando liga. Confere, com o Muse de verdade e uma configuração
// separada, que depois de uma mudança a conversa nova e a já aberta passam para um Muse que a releu.
// Não gasta uso: o teste liga o Muse com o provedor "echo", que só repete a mensagem.
import { MuseClient } from "@muse-code/sdk";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { tempFolder } from "./apoio.mjs";

// Conector de mentira: anota o próprio nome quando o Muse o liga.
const FAKE = `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(process.argv[3], process.argv[2] + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "falso", version: "1" } }
    : m.method === "tools/list" ? { tools: [] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});
`;

let folder;
let hub;
let config;
let marks;
let workspace;

const connect = async (name) => {
  const server = { type: "stdio", command: process.execPath, args: [path.join(folder.folder, "falso.mjs"), name, marks] };
  await writeFile(config, JSON.stringify({ schema_version: 1, mcpServers: { [name]: server } }));
};
const started = async () => (await readFile(marks, "utf8").catch(() => "")).split("\n").filter(Boolean);
async function waitFor(name) {
  for (let i = 0; i < 100 && !(await started()).includes(name); i += 1) await new Promise((r) => setTimeout(r, 100));
  return started();
}

before(async () => {
  folder = await tempFolder("reler");
  const dir = (name) => path.join(folder.folder, name);
  for (const name of ["config/muse", "dados", "pasta"]) await mkdir(dir(name), { recursive: true });
  await writeFile(dir("falso.mjs"), FAKE);
  [config, marks, workspace] = [dir("config/muse/settings.json"), dir("ligados.txt"), dir("pasta")];
  // O modo echo do servidor não grava as conversas, e sem gravar não dá para reabrir em outro Muse. Aqui o
  // servidor acha que é o Muse normal, e só o programa que ele liga recebe o provedor de mentira.
  delete process.env.MUSE_WEB_PROVIDER;
  const spawn = MuseClient.spawn.bind(MuseClient);
  MuseClient.spawn = (options) => spawn({ ...options, args: [...options.args, "--provider", "echo", "--trust-workspace"] });
  Object.assign(process.env, { XDG_CONFIG_HOME: dir("config"), XDG_DATA_HOME: dir("dados") });
  const { MuseHub } = await import("../muse.mjs");
  hub = new MuseHub();
});

after(async () => {
  await hub?.close();
  await folder?.remove();
});

test("conector trocado vale para a conversa nova e para a que já estava aberta", async () => {
  await connect("antigo");
  const first = await hub.start({ workspaceRoot: workspace });
  await hub.send(first.sessionId, { text: "oi" });
  assert.deepEqual(await waitFor("antigo"), ["antigo"]);
  for (let i = 0; i < 100 && hub.view(first.sessionId).meta.running; i += 1) await new Promise((r) => setTimeout(r, 100));

  await connect("novo");
  await rm(marks, { force: true });
  hub.refreshConnectors();
  await hub.send(first.sessionId, { text: "de novo" });
  assert.deepEqual(await waitFor("novo"), ["novo"], "a conversa aberta passou para um Muse que releu");
  const texts = () => hub.view(first.sessionId).items.filter((i) => i.kind === "userMessage").map((i) => i.displayText ?? i.text);
  for (let i = 0; i < 100 && !texts().includes("de novo"); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(texts(), ["oi", "de novo"], "é a mesma conversa, com o histórico");
});
