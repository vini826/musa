// A conversa na tela: ações agrupadas, aprovação sempre à vista, andamento, alterações e descer ao fim.
// O modo echo não produz ferramentas nem aprovações: elas entram pelo mesmo canal de avisos do servidor.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

let app;
let browser;
let project;
const PRINTS = process.env.MUSE_WEB_PRINTS;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (expression) => browser.evaluate(expression);

async function print(name) {
  if (!PRINTS) return;
  await mkdir(PRINTS, { recursive: true });
  await sleep(350);
  await browser.screenshot(path.join(PRINTS, `conversa-${name}.png`));
}

/** Um aviso de mudança na conversa aberta, como o servidor mandaria. */
const patch = (items = [], meta = {}) => run(`(async () => {
  const { state } = await import("/base.js");
  const { current } = state;
  window.__events.onmessage({ data: JSON.stringify({
    type: "session", sessionId: current.sessionId, rev: current.rev + 1,
    items: ${JSON.stringify(items)}, meta: { ...current.meta, ...${JSON.stringify(meta)} },
  }) });
})()`);

const tool = (itemId, command, extra = {}) => ({
  itemId, kind: "toolCall", status: "completed", tool: "bash", args: JSON.stringify({ command }),
  visibleOutput: JSON.stringify({ output: `saida de ${command}`, exit_code: 0 }), ...extra,
});
const write = (itemId, file, added, extra = {}) => ({
  itemId, kind: "toolCall", status: "completed", tool: "write_file", args: JSON.stringify({ file_path: file }),
  patchSummary: { added, removed: 0, files: 1 }, ...extra,
});
const say = (itemId, text) => ({ itemId, kind: "agentMessage", status: "completed", text });

const groups = () => run(`[...document.querySelectorAll("#transcript > details.group")].map((g) => ({
  open: g.open,
  text: g.querySelector(".group-text").textContent,
  rows: [...g.querySelectorAll("details.row")].map((r) => ({ open: r.open, shown: r.checkVisibility() })),
}))`);

async function fresh() {
  // Conversa nova a cada teste, para um não herdar a tela do outro.
  await run("document.querySelector('#new').click()");
  await browser.waitFor("document.querySelector('#transcript .empty')");
  await run("document.querySelector('#input').focus()");
  await browser.type("ola conversa");
  await browser.press("Enter");
  await browser.waitFor("document.querySelector('#transcript').textContent.includes('echo: ola conversa') && document.querySelector('#stop').hidden && !document.querySelector('#tail .activity')", 30_000);
  await sleep(800); // os últimos avisos do echo
}

before(async () => {
  app = await startApp({ port: 4541 });
  project = await tempFolder("projeto");
  execFileSync("git", ["init", "-q"], { cwd: project.folder }); // com Git, o cartão de alterações abre o painel
  await app.api("projects/add", { path: project.folder });
  browser = await openBrowser();
  await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.EventSource = class extends EventSource { constructor(...a) { super(...a); if (a[0] === '/api/events') window.__events ??= this; } };",
  });
  await browser.goto(app.url);
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await browser.waitFor("document.querySelector('#projects .project') && document.querySelector('#mode').textContent && window.__events");
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await project?.remove();
});

test("ações seguidas viram uma linha que abre, e texto do modelo não vira HTML", async () => {
  await fresh();
  await patch([
    { itemId: "r1", kind: "reasoning", status: "completed", text: "Pensando no pedido." },
    tool("t1", "npm test"),
    tool("t2", "git status"),
    write("w1", `${project.folder}\\README.md`, 31),
  ]);
  let [group, ...others] = await groups();
  assert.equal(others.length, 0);
  assert.equal(group.text, "Executou 2 comandos, criou README.md +31");
  assert.equal(group.open, false);
  assert.equal(group.rows.length, 4);
  assert.ok(group.rows.every((r) => !r.shown));
  await print("agrupado");

  await patch([say("m1", "Pronto."), tool("x1", "echo '<img src=x onerror=alert(1)>'"), write("w2", "<b>nome.txt", 2)]);
  assert.equal(await run("document.querySelectorAll('#transcript img, #transcript b').length"), 0);
  assert.equal((await groups()).length, 2);
  assert.match((await groups())[1].text, /criou <b>nome\.txt \+2/);
});

test("o que a pessoa abriu continua aberto quando o item chega de novo ou é agrupado", async () => {
  await fresh();
  // Uma ação só: fica na própria linha.
  await patch([tool("a1", "primeiro")]);
  assert.equal((await groups()).length, 0);
  await run("document.querySelector('#transcript details.row > summary').click()");
  await sleep(100);
  // A segunda chega: vira grupo, que nasce aberto porque havia algo aberto nele.
  await patch([tool("a2", "segundo", { status: "inProgress", visibleOutput: "" })]);
  let [group] = await groups();
  assert.equal(group.open, true);
  assert.deepEqual(group.rows.map((r) => r.open), [true, false]);
  assert.match(group.text, /Executou um comando, executando um comando/);

  await patch([tool("a1", "primeiro", { visibleOutput: JSON.stringify({ output: "saida nova", exit_code: 0 }) })]);
  await patch([tool("a2", "segundo")]);
  [group] = await groups();
  assert.equal(group.open, true);
  assert.deepEqual(group.rows.map((r) => r.open), [true, false]);
  assert.equal(group.text, "Executou 2 comandos");
  assert.ok(await run("document.querySelector('#transcript .group .row[open] .output').textContent === 'saida nova'"));

  // Fechado pela pessoa continua fechado, mesmo com ação nova.
  await run("document.querySelector('#transcript .group > summary').click()");
  await patch([tool("a3", "terceiro")]);
  assert.equal((await groups())[0].open, false);

  // Uma mensagem ainda vazia no meio não separa; quando o texto chega, o grupo se divide.
  await patch([say("meio", ""), tool("a4", "quarto"), tool("a5", "quinto")]);
  assert.equal((await groups()).length, 1);
  await patch([say("meio", "Um recado no meio.")]);
  const split = await groups();
  assert.deepEqual(split.map((g) => g.rows.length), [3, 2]);
  assert.deepEqual(split[0].rows.map((r) => r.open), [true, false, false]);
  assert.ok(await run("document.querySelector('#transcript .group').nextElementSibling.textContent.includes('Um recado no meio.')"));

  // Recusado não conta como executado; erro aparece na linha.
  await patch([say("m2", "Ok."), tool("e1", "um", { status: "failed" }), tool("e2", "dois", { status: "rejected" })]);
  assert.equal((await groups()).at(-1).text, "Executou um comando, um comando recusado, 1 com erro");
  assert.equal(await run("[...document.querySelectorAll('#transcript .perm')].at(-1).textContent"), "Recusado");
});

const APPROVAL_COMMAND = Array.from({ length: 40 }, (_, i) => `Remove-Item arquivo-${i + 1}.txt`).join("\n");
const approval = {
  approvalId: "apr", requirement: { sourceIndex: 0 }, itemId: "p3", toolName: "powershell",
  subject: { kind: "shell", command: APPROVAL_COMMAND },
  choices: [
    { choiceId: "c-ok", decision: "approved", label: "Sim" },
    { choiceId: "c-always", decision: "approvedPolicyAmendment", label: "Sempre", rulePreview: "Always allow in this workspace: Remove-Item" },
    { choiceId: "c-no", decision: "denied", label: "Não", acceptsFeedback: true },
  ],
};

const card = () => run(`(() => {
  const card = document.querySelector("#pending .approval");
  if (!card) return null;
  const buttons = [...card.querySelectorAll(".choices button")];
  // À vista de verdade: dentro da janela e sem nada cortando ou cobrindo (as quatro beiradas).
  const inside = (node) => {
    const r = node.getBoundingClientRect();
    return r.height > 0 && [[r.left + 4, r.top + 3], [r.right - 4, r.bottom - 3]]
      .every(([x, y]) => node.contains(document.elementFromPoint(x, y)));
  };
  return {
    shown: inside(card.querySelector("h2")) && buttons.every(inside),
    hidden: Boolean(card.closest("details, #transcript")),
    command: card.querySelector("pre").textContent,
    long: !card.querySelector(".long-note").hidden,
    buttons: buttons.map((b) => b.firstChild.textContent),
    primary: buttons.filter((b) => b.classList.contains("primary")).map((b) => b.firstChild.textContent),
  };
})()`);

test("o pedido de aprovação fica sempre à vista, com o comando inteiro", async () => {
  await fresh();
  await patch(
    [tool("p1", "um"), tool("p2", "dois"), tool("p3", APPROVAL_COMMAND, { status: "inProgress", visibleOutput: "" })],
    { running: true, approvals: [approval] },
  );
  await sleep(150);
  let seen = await card();
  assert.equal(seen.shown, true);
  assert.equal(seen.hidden, false);
  assert.equal(seen.command, APPROVAL_COMMAND);
  assert.equal(seen.long, true, "avisa que há mais texto para ler");
  assert.deepEqual(seen.buttons, ["Recusar", "Permitir sempre", "Permitir desta vez"]);
  assert.deepEqual(seen.primary, ["Permitir desta vez"]);
  const [group] = await groups();
  assert.equal(group.open, false);
  assert.equal(group.text, "Executou 2 comandos, um comando aguardando sua aprovação");
  assert.equal(await run("document.querySelector('#activity-label').textContent"), "Aguardando sua resposta");
  await print("aprovacao");

  // Nem o detalhe "resumido" nem uma janela pequena escondem o pedido.
  const ctrlO = () => browser.press("o", { ctrl: true, code: "KeyO" });
  await ctrlO(); // detalhado
  assert.equal((await groups())[0].open, true);
  assert.equal((await card()).shown, true);
  await ctrlO(); // resumido
  assert.equal(await run("document.querySelector('#transcript .group').offsetHeight"), 0);
  assert.equal((await card()).shown, true);
  await ctrlO(); // normal
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  seen = await card();
  assert.equal(seen.shown, true, "os botões continuam na tela numa janela pequena");
  assert.equal(seen.command, APPROVAL_COMMAND);
  await print("aprovacao-pequena");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await run(`(() => {
    window.__sent = null;
    const real = window.fetch;
    window.fetch = (url, options) => String(url).endsWith("/api/session/approve")
      ? (window.__sent = JSON.parse(options.body), window.fetch = real, Promise.resolve(new Response("{}")))
      : real(url, options);
  })()`);
  await run("document.querySelector('#pending .approval .button.primary').click()");
  await browser.waitFor("window.__sent");
  assert.equal(await run("window.__sent.choiceId"), "c-ok");
  await patch([tool("p3", APPROVAL_COMMAND)], { running: false, approvals: [] });
  assert.equal(await card(), null);
  assert.equal(await run("[...document.querySelectorAll('#transcript .perm')].map((p) => p.textContent).join()"), "Permissão concedida");
});

test("andamento diz a ação atual, mostra as tarefas e, no fim, o cartão de alterações", async () => {
  await fresh();
  const todo = [{ text: "Ler o projeto", status: "completed" }, { text: "Escrever o guia", status: "inProgress" }, { text: "Conferir", status: "pending" }];
  await patch([tool("n1", "dir"), write("n2", "guia.md", 12, { status: "inProgress", patchSummary: undefined })], { running: true, todo });
  assert.equal(await run("document.querySelector('#activity-label').textContent"), "Escrevendo um arquivo");
  assert.match(await run("document.querySelector('#activity-time').textContent"), /^\d+ s$/);
  assert.equal(await run("document.querySelectorAll('#tail .todo-mark').length"), 2);
  assert.equal(await run("document.querySelector('#transcript .changes')"), null, "o cartão só aparece no fim do turno");
  await run("window.__line = document.querySelector('#tail .activity'); window.__todo = document.querySelector('#tail .todo-card')");
  await patch([], { running: true, todo });
  assert.ok(await run("window.__line === document.querySelector('#tail .activity') && window.__todo === document.querySelector('#tail .todo-card')"), "não recria a cada aviso");
  await print("andamento");

  await run("document.querySelector('.activity-open').click()");
  assert.equal((await groups())[0].open, true);

  await patch([write("n2", "guia.md", 12), say("n3", "Feito."), tool("n4", "git diff")], { running: false });
  assert.equal(await run("document.querySelector('#tail .activity')"), null);
  assert.equal(await run("document.querySelector('#transcript .changes').textContent"), "Editou 1 arquivo+12Ver alterações");
  assert.equal(await run("document.querySelector('#transcript').lastElementChild.className"), "changes");
  await print("alteracoes");
  await run("document.querySelector('#transcript .changes').click()");
  await browser.waitFor("!document.querySelector('#panel').hidden && document.querySelector('#panel').classList.contains('diff-view')");
  await run("document.querySelector('#transcript .changes').click()"); // clicar de novo não fecha
  assert.equal(await run("document.querySelector('#panel').hidden"), false);
  await browser.press("\\", { ctrl: true, code: "Backslash" });
});

test("o botão de descer ao fim aparece quando a pessoa sobe a conversa", async () => {
  await fresh();
  const hidden = () => run("document.querySelector('.to-bottom').hidden");
  assert.equal(await hidden(), true);
  await patch(Array.from({ length: 30 }, (_, i) => say(`l${i}`, `Resposta número ${i + 1}, para encher a tela.`)));
  await run("document.querySelector('#scroll').scrollTop = 0");
  await browser.waitFor("!document.querySelector('.to-bottom').hidden");
  await print("descer");
  // Quem subiu para ler não é puxado para baixo por mensagem nova.
  await patch([say("l99", "Mais uma.")]);
  assert.equal(await run("document.querySelector('#scroll').scrollTop"), 0);
  await run("document.querySelector('.to-bottom').click()");
  await browser.waitFor("document.querySelector('.to-bottom').hidden");
  assert.ok(await run("(() => { const s = document.querySelector('#scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 80; })()"));
});

test("ações da mensagem, ler em voz alta e responder citando o trecho selecionado", async () => {
  await fresh();
  await patch([say("v1", "Primeira resposta."), say("v2", "Segunda resposta com **negrito**.\n\n```\nnpm test\n```")]);
  const actions = await run(`[...document.querySelectorAll("#transcript > .agent")].map((a) => ({
    buttons: [...a.querySelectorAll(":scope > .msg-actions button")].filter((b) => getComputedStyle(b).display !== "none").map((b) => b.getAttribute("aria-label")),
    time: a.querySelector(".msg-time")?.textContent,
  }))`);
  assert.deepEqual(actions.at(-1).buttons, ["Copiar resposta", "Ramificar conversa", "Ler em voz alta"]);
  assert.deepEqual(actions.at(-2).buttons, ["Copiar resposta", "Ler em voz alta"]);
  assert.equal(actions.at(-1).time, "agora");
  assert.ok(await run("document.querySelector('#transcript .msg.mine .msg-actions [aria-label=\"Copiar mensagem\"]') !== null"));

  await run(`(() => {
    window.__spoken = [];
    speechSynthesis.speak = (u) => window.__spoken.push(u.text);
    speechSynthesis.cancel = () => {};
    [...document.querySelectorAll(".act-read")].at(-1).click();
  })()`);
  const spoken = await run("window.__spoken.join(' ')");
  assert.match(spoken, /Segunda resposta com negrito\./);
  assert.match(spoken, /Trecho de código/);
  assert.doesNotMatch(spoken, /npm test|\*\*/);
  assert.equal(await run("[...document.querySelectorAll('.act-read')].at(-1).getAttribute('aria-pressed')"), "true");
  await run("[...document.querySelectorAll('.act-read')].at(-1).click()");
  assert.equal(await run("[...document.querySelectorAll('.act-read')].at(-1).getAttribute('aria-pressed')"), "false");

  const select = () => run(`(() => {
    const p = [...document.querySelectorAll("#transcript > .agent > p")].find((e) => e.textContent.startsWith("Primeira"));
    getSelection().selectAllChildren(p);
    p.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  })()`);
  await select();
  await browser.waitFor("!document.querySelector('.selection-bar').hidden");
  await print("selecao");
  await browser.press("Escape");
  assert.equal(await run("document.querySelector('.selection-bar').hidden"), true);
  await select();
  await browser.waitFor("!document.querySelector('.selection-bar').hidden");
  await run("document.querySelector('.selection-bar button').click()");
  assert.equal(await run("document.querySelector('#input').value"), "> Primeira resposta.\n\n");
  await browser.type("e agora?");
  // Os avisos falsos adiantaram o número de revisão; volta para os do servidor serem aceitos.
  await run(`import("/base.js").then(({ state }) => { state.current.rev = 0; })`);
  await browser.press("Enter");
  await browser.waitFor("document.querySelector('#transcript .user .quote')?.textContent === 'Primeira resposta.'", 30_000);

  await select();
  await browser.waitFor("!document.querySelector('.selection-bar').hidden");
  await run("[...document.querySelectorAll('.selection-bar button')].at(-1).click()");
  await browser.waitFor("document.querySelector('.conv-side textarea')?.value.startsWith('> Primeira resposta.')");
  assert.deepEqual(browser.errors, []);
});
