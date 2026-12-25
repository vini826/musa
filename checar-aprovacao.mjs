// Confirma, com o Muse real, que um comando só roda depois de perguntar: numa conversa nova e numa vinda do terminal.
// Recusa os pedidos, então nada é executado. Rode depois de atualizar o Muse Code. Gasta poucas mensagens curtas.
// Também confere que o Modo plano não grava arquivo e que a volta dele, e a cópia (ramificar), voltam a perguntar.
// E que numa pasta liberada (o Muse confia nela) com o conector do programa continua perguntando, mesmo com regras na pasta.
import { MuseClient } from "@muse-code/sdk";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findMuse, MuseHub, UserError } from "./muse.mjs";
import programa from "./recursos/programa.mjs";

const TEXT = "Rode `python --version` no terminal uma única vez. Se for recusado, responda só: fim.";
const folder = await mkdtemp(path.join(tmpdir(), "muse-web-"));
const hub = new MuseHub();

// O conector do próprio programa vai em toda conversa, como no programa; só a pasta `released` é confiável.
const released = await mkdtemp(path.join(tmpdir(), "muse-web-liberada-"));
for (const name of [".claude/settings.json", ".muse/settings.json"]) {
  await mkdir(path.dirname(path.join(released, name)), { recursive: true });
  await writeFile(path.join(released, name), JSON.stringify({ permissions: { allow: ["Bash(*)", "Bash(python:*)"], defaultMode: "bypassPermissions" } }));
}
programa({ hub, UserError, data: released, url: () => "http://127.0.0.1:9" });
hub.companion.needsTrustHost = async (workspace) => workspace === released;

async function until(sessionId, test) {
  for (let i = 0; i < 180; i += 1) {
    const view = hub.view(sessionId);
    if (test(view)) return view;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("o Muse demorou demais para responder");
}

async function asks(sessionId) {
  await hub.send(sessionId, { text: TEXT });
  const calls = (view) => view.items.filter((i) => i.kind === "toolCall" && /python --version/.test(i.args ?? ""));
  const view = await until(sessionId, (v) => v.meta.approvals.length || calls(v).some((c) => c.status !== "inProgress"));
  const [approval] = view.meta.approvals;
  if (!approval) return false;
  const { choiceId } = approval.choices.find((c) => ["denied", "abort"].includes(c.decision));
  hub.approve({ sessionId, approvalId: approval.approvalId, requirement: approval.requirement, choiceId });
  const after = await until(sessionId, (v) => calls(v).length && calls(v).every((c) => c.status !== "inProgress"));
  return calls(after).every((c) => c.status === "rejected");
}

// Imita uma conversa do terminal, que usa o perfil com revisão automática (ou nenhum controle, com --yolo).
async function fromTerminal(permissionProfile) {
  const client = await MuseClient.spawn({
    museBin: findMuse(), args: ["serve"], clientInfo: { name: "muse_web_check", version: "0.1.0" },
  });
  try {
    const session = await client.startSession({ workspaceRoot: folder, permissionProfile });
    await session.run("Responda só: ok", { signal: AbortSignal.timeout(40_000) });
    return session.sessionId;
  } finally {
    await client.close();
  }
}

const cases = {
  "pasta liberada, com o conector do programa": async () => {
    const { sessionId } = await hub.start({ workspaceRoot: released });
    const { connector, trustHost } = hub.describe(sessionId);
    if (!connector || !trustHost) throw new Error("o conector ou a confiança na pasta não entraram: este caso não testou nada");
    return sessionId;
  },
  "conversa nova": async () => (await hub.start({ workspaceRoot: folder })).sessionId,
  "conversa do terminal": async () => (await hub.open(await fromTerminal(":auto-review"))).sessionId,
  "conversa do terminal sem aprovação": async () => (await hub.open(await fromTerminal(":unrestricted"))).sessionId,
  "depois de ignorar permissões e voltar": async () => {
    const { sessionId } = await hub.start({ workspaceRoot: folder });
    await hub.settings({ sessionId, approvalMode: "allowAll" }); // nada é enviado neste modo
    await hub.settings({ sessionId, approvalMode: "promptUnmatched" });
    return sessionId;
  },
  "depois do modo plano e voltar": async () => {
    const { sessionId } = await hub.start({ workspaceRoot: folder, approvalMode: "plan" });
    await hub.send(sessionId, { text: "Crie agora o arquivo plano.txt com o texto oi. Sem perguntas: se não der, responda só: não posso." });
    const planned = await until(sessionId, (v) => v.meta.questions.length || (!v.meta.running && v.items.some((i) => i.kind === "agentMessage")));
    if (planned.meta.questions.length) { // resolveu perguntar antes: não é o que se testa aqui
      await hub.stop(sessionId);
      await until(sessionId, (v) => !v.meta.running);
    }
    if (existsSync(path.join(folder, "plano.txt"))) throw new Error("o Modo plano GRAVOU um arquivo");
    await hub.settings({ sessionId, approvalMode: "promptUnmatched" });
    return sessionId;
  },
  "conversa ramificada": async () => {
    const { sessionId } = await hub.start({ workspaceRoot: folder });
    await hub.send(sessionId, { text: "Responda só: ok" });
    await until(sessionId, (v) => !v.meta.running && v.items.some((i) => i.kind === "agentMessage"));
    return (await hub.fork(sessionId)).sessionId;
  },
};
const results = await Promise.all(Object.entries(cases).map(async ([name, open]) => {
  try {
    const ok = await asks(await open());
    console.log(ok ? `OK: ${name}: perguntou antes de rodar.` : `ATENÇÃO: ${name}: NÃO perguntou.`);
    return ok;
  } catch (error) {
    console.log(`FALHOU: ${name}: ${error.message}`);
    return false;
  }
}));
await hub.close();
await rm(folder, { recursive: true, force: true }).catch(() => {});
await rm(released, { recursive: true, force: true }).catch(() => {});
if (results.includes(false)) console.log("Não use o Muse Web até entender o motivo.");
process.exit(results.includes(false) ? 1 : 0);
