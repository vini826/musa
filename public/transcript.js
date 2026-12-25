// A conversa: mensagens, ações do Muse (agrupadas), pedidos de aprovação, tarefas e linha de andamento.
// Estilos em conversa.css. Texto do modelo e de arquivos só entra como texto, nunca como HTML.
import { markdown } from "./markdown.js";
import { $, state, h, icon, api, attempt, banner, busy, reveal, parseArgs, prettyJson, relativePath, folderName, ago } from "./base.js";
import { registry } from "./extensoes.js";
import { openPanel, panelView } from "./panel.js";
import { insertText } from "./composer.js";

const HIDDEN = new Set(["hookRun", "reminderChild", "earlierHistory", "bodyCompletion", "sideChat"]);
const STATUS = {
  inProgress: ["dot", "em andamento"], completed: ["check", "concluído"], failed: ["x", "falhou"],
  cancelled: ["x", "cancelado"], rejected: ["x", "recusado"], timedOut: ["x", "tempo esgotado"],
};
const GROUPED = new Set(["toolCall", "reasoning", "subagent", "workflow"]);
const SHELLS = new Set(["bash", "powershell", "shell"]);

const TOOL_NAMES = {
  write_todos: "Atualizou as tarefas", write_file: "Escreveu o arquivo", edit_file: "Editou o arquivo",
  apply_patch: "Editou arquivos", read_file: "Leu o arquivo", list_dir: "Listou a pasta", glob: "Procurou arquivos",
  grep: "Procurou no texto", search: "Procurou no projeto", web_search: "Pesquisou na internet", web_fetch: "Abriu uma página",
};
const KINDS = {
  write_todos: "todos", write_file: "write", edit_file: "edit", apply_patch: "edit", read_file: "read", list_dir: "list",
  glob: "search", grep: "search", search: "search", web_search: "web", web_fetch: "page",
};
// [fez, fazendo, um, vários]. Sem "vários", o texto não muda com a quantidade.
const PHRASES = {
  command: ["executou", "executando", "um comando", "comandos"],
  create: ["criou", "criando", "um arquivo", "arquivos"],
  write: ["reescreveu", "escrevendo", "um arquivo", "arquivos"],
  edit: ["editou", "editando", "um arquivo", "arquivos"],
  read: ["leu", "lendo", "um arquivo", "arquivos"],
  list: ["listou", "listando", "uma pasta", "pastas"],
  search: ["procurou", "procurando", "no projeto"],
  web: ["pesquisou", "pesquisando", "na internet"],
  page: ["abriu", "abrindo", "uma página", "páginas"],
  todos: ["atualizou", "atualizando", "as tarefas"],
  agent: ["usou", "usando", "um subagente", "subagentes"],
  flow: ["rodou", "rodando", "um fluxo", "fluxos"],
  app: ["usou", "usando", "o próprio programa"],
  other: ["usou", "usando", "uma ferramenta", "ferramentas"],
};
const DOING = {
  command: "Executando um comando", create: "Escrevendo um arquivo", write: "Escrevendo um arquivo", edit: "Editando um arquivo",
  read: "Lendo um arquivo", list: "Listando uma pasta", search: "Procurando no projeto", web: "Pesquisando na internet",
  page: "Abrindo uma página", todos: "Atualizando as tarefas", agent: "Esperando um subagente", flow: "Rodando um fluxo", think: "Pensando",
};

/** As ferramentas do próprio programa (recursos/programa.mjs) têm um nome sorteado por conversa. */
const PROGRAM_TOOLS = {
  ver: "Consultar o programa", abrir: "Mostrar na tela", organizar_conversa: "Organizar conversa", aparencia: "Aparência",
  pedir_conector: "Pedir conector", pedir_plugin: "Pedir plugin", pedir_rotina: "Pedir rotina",
  pedir_oficina: "Pedir a oficina", pedir_instalacao: "Pedir instalação",
};
const programTool = (tool) => PROGRAM_TOOLS[/^mcp__musa_[0-9a-f]+__(\w+)$/.exec(tool ?? "")?.[1]];

// Desenhos próprios, acrescentados à folha de ícones da página.
for (const [name, d] of Object.entries({
  "msg-fork": "M5 16.5V4M5 11c0-3 9-1.5 9-6.5M11.5 6.5 14 4l2.5 2.5",
  "msg-read": "M3.5 8h3L11 4.5v11L6.5 12h-3zM13.5 7.5a3.5 3.5 0 0 1 0 5M15.5 5.500a6.5 6.5 0 0 1 0 9",
  "msg-reply": "M8 5 3.5 9.5 8 14M3.5 9.5H11c3.5 0 5.5 2 5.500 6",
  "msg-side": "M3 4h14v9.500h-7l-4 3v-3H3zM10 6.500v4.500M7.750 8.750h4.500",
  "msg-down": "M10 4v12M5 11l5 5 5-5",
})) {
  const ns = "http://www.w3.org/2000/svg";
  const symbol = document.createElementNS(ns, "symbol");
  symbol.id = `i-${name}`;
  symbol.setAttribute("viewBox", "0 0 20 20");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  symbol.append(path);
  document.querySelector(".sprite").append(symbol);
}

// Nível de detalhe (Ctrl+O, recursos/acabamento.js): "brief" esconde ações e raciocínio, "full" abre tudo.
let detail = "normal";
const granted = new Set(); // ações que a pessoa autorizou nesta tela
const firstSeen = new Map(); // itemId -> quando chegou ao vivo (usado se o Muse não informar o horário)

const atBottom = () => $("scroll").scrollHeight - $("scroll").scrollTop - $("scroll").clientHeight < 80;
const stickToBottom = () => { $("scroll").scrollTop = $("scroll").scrollHeight; };

export function setDetail(level) {
  const stick = atBottom();
  const previous = detail;
  detail = level;
  document.body.dataset.detail = level;
  for (const node of $("transcript").querySelectorAll("details.group, details.row")) {
    if (level === "full") {
      if (node.expand) node.expand();
      else node.open = true;
    } else if (previous === "full") node.open = false;
  }
  if (stick) stickToBottom();
}

// ---------- ações do Muse ----------

function toolSummary(item) {
  const args = parseArgs(item.args);
  return args.command ?? args.cmd ?? args.file_path ?? args.path ?? args.pattern ?? args.query ?? args.url ?? "";
}

const exitCode = (item) => item.exitCode ?? parseArgs(item.visibleOutput).exit_code;

function kindOf(item) {
  if (item.kind === "subagent") return "agent";
  if (item.kind === "workflow") return "flow";
  if (item.kind === "reasoning") return "think";
  if (SHELLS.has(item.tool) || (!item.tool && item.commandText)) return "command";
  if (programTool(item.tool)) return "app";
  const kind = KINDS[item.tool] ?? "other";
  // Escrita sem nenhuma linha removida: o arquivo é novo.
  return kind === "write" && item.patchSummary && !item.patchSummary.removed ? "create" : kind;
}

/** Os arquivos que uma edição tocou, quando dá para saber pelo pedido. */
function filesOf(item) {
  const args = parseArgs(item.args);
  const path = args.file_path ?? args.path;
  if (typeof path === "string") return [path];
  const patch = Object.values(args).find((v) => typeof v === "string" && v.includes("*** ")) ?? String(item.args ?? "");
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm)].map((match) => match[1]);
}

const stats = (added, removed) => h("span", { class: "patch number" },
  h("span", { class: "add" }, `+${added}`), removed > 0 && " ", removed > 0 && h("span", { class: "del" }, `−${removed}`));

function toolBody(item) {
  const body = h("div", { class: "tool-body" });
  const command = parseArgs(item.args).command ?? item.commandText;
  if (item.patchRef) {
    body.append(lazyOutput(item, item.patchRef));
    if (item.failureReason) body.append(h("p", { class: "fail" }, item.failureReason));
    return body;
  }
  if (command) body.append(h("pre", { class: "command" }, reveal(command)));
  else if (item.args && item.args !== "{}") body.append(h("pre", {}, reveal(prettyJson(item.args))));
  // O terminal devolve um JSON com a saída dentro; mostra só o que interessa.
  const shell = parseArgs(item.visibleOutput);
  const output = typeof shell.output === "string" ? shell.output.trimEnd() : item.visibleOutput;
  if (output) body.append(h("pre", { class: "output" }, output));
  if (shell.exit_code) body.append(h("p", { class: "fail" }, `Terminou com erro (código ${shell.exit_code}).`));
  if (item.truncated && item.outputRef) body.append(lazyOutput(item, item.outputRef, "Ver saída completa"));
  if (item.failureReason) body.append(h("p", { class: "fail" }, item.failureReason));
  if (!body.childNodes.length) body.append(h("p", { class: "hint" }, "Sem saída."));
  return body;
}

// Com `label`, espera um clique; sem, carrega na hora.
function lazyOutput(item, ref, label) {
  const holder = h("div", {});
  const { sessionId } = state.current;
  const load = async () => {
    const result = await attempt(() => api("session/output", { sessionId, itemId: item.itemId, ref }));
    if (!result) return;
    const stick = detail === "full" && atBottom(); // tudo aberto: o fim da conversa continua à vista
    if (result.content === null) holder.replaceChildren(h("p", { class: "hint" }, "Este conteúdo não é texto."));
    else holder.replaceChildren(renderOutput(result));
    if (stick) stickToBottom();
  };
  if (label) holder.append(h("button", { class: "button", type: "button", onclick: load }, label));
  else {
    holder.append(h("p", { class: "hint" }, "Carregando alterações…"));
    load();
  }
  return holder;
}

function renderOutput({ content, mediaType, eof }) {
  const box = h("div", {});
  const patch = mediaType === "application/json" ? parseArgs(content) : null;
  if (Array.isArray(patch?.files)) {
    for (const file of patch.files) {
      box.append(h("p", { class: "file" }, relativePath(file.path)));
      const lines = (file.hunks ?? []).flatMap((hunk) => hunk.lines);
      box.append(h("pre", { class: "diff" }, lines.map((line) => {
        const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
        return h("span", { class: kind }, `${line}\n`);
      })));
    }
  } else box.append(h("pre", { class: "output" }, patch ? prettyJson(content) : content));
  if (!eof) box.append(h("p", { class: "hint" }, "Mostrando os primeiros 512 KB."));
  return box;
}

function disclosure(item, summary, build) {
  const node = h("details", { class: `row ${item.status}` }, h("summary", {}, summary, icon("chevron")));
  let built = false;
  const fill = () => {
    if (!node.open || built) return;
    built = true;
    node.append(build());
  };
  node.addEventListener("toggle", fill);
  node.expand = () => {
    node.open = true;
    fill();
  };
  return node;
}

function statusIcon(item) {
  const [name, label] = STATUS[item.status] ?? ["dot", item.status];
  return h("span", { class: `state ${item.status}`, title: label }, icon(name), h("span", { class: "sr" }, label));
}

function toolName(item) {
  const program = programTool(item.tool);
  if (program) return program;
  if (item.kind === "userShell") return item.bashTitle ?? "Seu comando";
  if (item.bashTitle) return item.bashTitle;
  if (kindOf(item) === "command") {
    return item.status === "inProgress" ? "Executando um comando" : item.status === "rejected" ? "Comando recusado" : "Executou um comando";
  }
  const label = item.displayLabel?.[item.status === "inProgress" ? "active" : item.status === "completed" ? "done" : "neutral"];
  return TOOL_NAMES[item.tool] ?? label ?? item.tool ?? "Ação";
}

/** "Permissão concedida", "Aguardando aprovação" ou "Recusado", na linha da própria ação. */
function markRow(node, item) {
  const summary = node.querySelector?.(":scope > summary");
  if (!summary) return;
  const asking = Boolean(state.current.meta.approvals.some((a) => a.itemId === item.itemId));
  const text = item.status === "rejected" ? "Recusado" : asking ? "Aguardando aprovação" : granted.has(item.itemId) ? "Permissão concedida" : "";
  let tag = summary.querySelector(":scope > .perm");
  if (!text) return tag?.remove();
  if (!tag) {
    tag = h("span", { class: "perm" });
    summary.lastElementChild.before(tag);
  }
  tag.classList.toggle("asking", asking);
  if (tag.textContent !== text) tag.textContent = text;
}

// ---------- mensagens ----------

function copyButton(text, label = "Copiar resposta", kind = "copy") {
  const button = h("button", { class: `icon-button ${kind}`, type: "button", title: "Copiar", "aria-label": label }, icon("copy"));
  button.addEventListener("click", async () => {
    await attempt(() => navigator.clipboard.writeText(text));
    button.replaceChildren(icon("check"));
    setTimeout(() => button.replaceChildren(icon("copy")), 1200);
  });
  return button;
}

/** A resposta do Muse, com um botão de copiar em cada bloco de código. */
function answer(text) {
  const content = markdown(text);
  for (const pre of content.querySelectorAll("pre")) {
    const box = h("div", { class: "code" });
    pre.replaceWith(box);
    box.append(pre, copyButton(pre.textContent, "Copiar código"));
  }
  return content;
}

// Ler em voz alta, com a voz do computador.
let speaking = null; // itemId em leitura
let speechRound = 0;

function syncSpeech() {
  for (const button of $("transcript").querySelectorAll(".act-read")) {
    const on = button.dataset.item === speaking;
    if (button.getAttribute("aria-pressed") === String(on)) continue;
    button.setAttribute("aria-pressed", String(on));
    button.title = on ? "Parar a leitura" : "Ler em voz alta";
    button.replaceChildren(icon(on ? "stop" : "msg-read"));
    button.parentElement.classList.toggle("speaking", on);
  }
}

function stopSpeech() {
  speechRound += 1;
  speaking = null;
  window.speechSynthesis?.cancel();
  syncSpeech();
}

function spokenText(source) {
  const box = h("div", {}, markdown(source));
  for (const pre of box.querySelectorAll("pre")) pre.replaceWith("Trecho de código.");
  for (const part of box.querySelectorAll("li, tr, th, td")) part.append(". ");
  return [...box.childNodes].map((node) => node.textContent).join("\n");
}

function readAloud(itemId, source) {
  const stop = speaking === itemId;
  stopSpeech();
  if (stop) return;
  // Frases curtas: textos longos de uma vez só costumam parar no meio.
  const parts = spokenText(source).match(/[^.!?\n]{1,220}(?:[.!?]+|\n|$|(?=\s))/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  if (!parts.length) return;
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith("pt"));
  // De preferência uma voz instalada no computador, para o texto não sair dele.
  const voice = voices.find((v) => v.localService && /br/i.test(v.lang)) ?? voices.find((v) => v.localService);
  speaking = itemId;
  const round = speechRound;
  const end = () => {
    if (round !== speechRound) return;
    speaking = null;
    syncSpeech();
  };
  parts.forEach((part, index) => {
    const speech = new SpeechSynthesisUtterance(part);
    speech.lang = "pt-BR";
    if (voice) speech.voice = voice;
    speech.onerror = end;
    if (index === parts.length - 1) speech.onend = end;
    window.speechSynthesis.speak(speech);
  });
  syncSpeech();
}

const command = (name) => registry.commands.find((entry) => entry.name === name);

function messageTime(item) {
  const at = item.recordedAt ? Date.parse(item.recordedAt) : firstSeen.get(item.itemId);
  if (!at) return null;
  const date = new Date(at);
  return h("time", { class: "msg-time", dateTime: date.toISOString(), title: date.toLocaleString("pt-BR") }, ago(date.toISOString()));
}

/** "há 8 min" é recalculado quando o mouse chega. */
function keepTimeFresh(node) {
  node.addEventListener("pointerenter", () => {
    const time = node.querySelector(".msg-time");
    if (time) time.textContent = ago(time.dateTime);
  });
  return node;
}

/** A imagem grande, por cima de tudo. Clique ou Esc fecha. */
function zoom(src) {
  const dialog = h("dialog", { class: "picture-zoom", "aria-label": "Imagem ampliada" }, h("img", { src, alt: "Imagem enviada" }));
  dialog.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function userBubble(item) {
  const text = item.displayText ?? item.text ?? "";
  // Trechos citados com "Responder" aparecem como citação.
  const lines = text.split("\n");
  let quoted = 0;
  while (quoted < lines.length && /^>( |$)/.test(lines[quoted])) quoted += 1;
  const quote = lines.slice(0, quoted).map((line) => line.replace(/^> ?/, "")).join("\n");
  const rest = lines.slice(quoted).join("\n").replace(/^\n+/, "");
  const body = h("div", { class: "user-text" }, rest);
  const bubble = h("div", { class: "user" }, quoted > 0 && h("blockquote", { class: "quote" }, quote), body);
  if (rest.length > 700 || rest.split("\n").length > 10) {
    body.classList.add("clamped");
    const more = h("button", { class: "link", type: "button" }, "Mostrar mais");
    more.addEventListener("click", () => {
      const clamped = body.classList.toggle("clamped");
      more.textContent = clamped ? "Mostrar mais" : "Mostrar menos";
    });
    bubble.append(more);
  }
  const actions = h("div", { class: "msg-actions" }, messageTime(item), copyButton(text, "Copiar mensagem", "act"));
  const pictures = item.pictures?.length && h("div", { class: "user-pictures" }, item.pictures.map((src, i) => h("button", {
    class: "user-picture", type: "button", title: "Ampliar", "aria-label": `Ampliar a imagem ${i + 1}`,
    onclick: () => zoom(src),
  }, h("img", { src, alt: `Imagem enviada ${i + 1}` }))));
  // Mensagem só com imagem: sem balão vazio.
  return keepTimeFresh(h("div", { class: "msg mine" }, pictures, (text.trim() || !pictures) && bubble, actions));
}

function agentMessage(item) {
  const done = item.status !== "inProgress";
  const actions = done && h("div", { class: "msg-actions" },
    copyButton(item.text, "Copiar resposta", "act"),
    // Ramificar copia a conversa inteira: só faz sentido na última resposta (conversa.css esconde nas outras).
    command("ramificar") && h("button", {
      class: "icon-button act act-fork", type: "button", title: "Ramificar a conversa a partir daqui", "aria-label": "Ramificar conversa",
      onclick: () => command("ramificar").run(),
    }, icon("msg-fork")),
    "speechSynthesis" in window && h("button", {
      class: "icon-button act act-read", type: "button", "data-item": item.itemId, title: "Ler em voz alta",
      "aria-label": "Ler em voz alta", "aria-pressed": "false", onclick: () => readAloud(item.itemId, item.text),
    }, icon("msg-read")),
    messageTime(item));
  const node = h("div", { class: "agent" }, answer(item.text),
    item.cutOff && h("p", { class: "fail" }, "A resposta foi interrompida antes do fim."), actions);
  return keepTimeFresh(node);
}

function renderItem(item) {
  if (item.retracted || HIDDEN.has(item.kind)) return null;
  switch (item.kind) {
    case "userMessage":
      return userBubble(item);
    case "agentMessage":
      return item.text ? agentMessage(item) : null;
    case "reasoning": {
      const text = item.summary?.length ? item.summary.join("\n\n") : item.text;
      if (!text) return null;
      const label = item.status === "inProgress" ? "Pensando…" : "Pensou sobre isso";
      return disclosure(item, [statusIcon(item), h("span", {}, label)], () => h("div", { class: "agent muted" }, markdown(text)));
    }
    case "toolCall":
    case "userShell":
      return disclosure(item, [
        statusIcon(item), h("span", { class: "tool" }, toolName(item)),
        h("code", {}, reveal(item.commandText ?? toolSummary(item))),
        item.patchSummary && stats(item.patchSummary.added, item.patchSummary.removed),
      ], () => toolBody(item));
    case "subagent":
    case "workflow":
      return disclosure(item, [
        statusIcon(item), h("span", { class: "tool" }, item.kind === "subagent" ? "Subagente" : "Fluxo"),
        h("span", { class: "clip" }, item.role ?? item.fallbackText ?? ""),
      ], () => h("div", { class: "agent muted" }, markdown(item.finalSummary ?? item.message ?? item.objective ?? item.fallbackText ?? "")));
    case "compaction":
      return h("p", { class: "note divider" }, "Conversa resumida para liberar espaço");
    default: {
      const text = item.text ?? item.fallbackText ?? item.message;
      return text ? h("p", { class: `note ${item.noticeSeverity ?? ""}` }, text) : null;
    }
  }
}

export function upsertItem(item) {
  const transcript = $("transcript");
  const old = state.current.items.get(item.itemId);
  const json = JSON.stringify(item);
  if (old?.json === json) return; // o mesmo item de novo: não mexe no que está aberto, rolado ou selecionado
  const live = !old && Boolean(state.current.ready);
  if (live) firstSeen.set(item.itemId, Date.now());
  const node = renderItem(item) ?? document.createComment(item.kind);
  if (old) {
    const scrolls = [...old.node.querySelectorAll?.("pre") ?? []].map((p) => p.scrollTop);
    const focused = old.node.contains(document.activeElement);
    const wasOpen = old.node.open;
    old.node.replaceWith(node);
    if (wasOpen && node.expand) {
      node.expand();
      node.querySelectorAll("pre").forEach((p, i) => { p.scrollTop = scrolls[i] ?? 0; });
    }
    if (focused) node.querySelector?.("summary")?.focus({ preventScroll: true });
  } else {
    transcript.append(node);
    // A mensagem da própria pessoa já está na tela (a cópia do envio): entra sem piscar.
    if (live && node.nodeType === 1 && !(item.kind === "userMessage" && state.sending)) {
      node.classList.add("fresh");
      node.addEventListener("animationend", () => node.classList.remove("fresh"), { once: true });
    }
  }
  // Com tudo aberto, ação nova já nasce aberta; a que a pessoa fechou continua fechada.
  if (detail === "full" && !(old?.node instanceof HTMLDetailsElement)) node.expand?.();
  state.current.items.set(item.itemId, { item, node, json });
  markRow(node, item);
  if (speaking) syncSpeech();
  scheduleLayout();
}

// ---------- agrupamento e cartão de alterações ----------

// As ações seguidas viram uma linha só. A ordem vem de state.current.items; aqui só se arruma o DOM,
// reaproveitando os mesmos nós, para não fechar o que a pessoa abriu.
let layoutQueued = false;
function scheduleLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  queueMicrotask(() => {
    layoutQueued = false;
    layout();
  });
}

/** Põe `nodes` em ordem dentro de `parent`, movendo só o que está fora do lugar. */
function arrange(parent, nodes, cursor = parent.firstChild) {
  for (const node of nodes) {
    if (node === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(node, cursor);
  }
}

/** O resumo de um grupo: "Executou 2 comandos, criou x.md +31". */
function groupSummary(entries) {
  const asking = new Set(state.current.meta.approvals.map((a) => a.itemId));
  const done = new Map(); // tipo -> { count, files, added, removed, names }
  const extra = new Map(); // "command recusado" -> quantos
  const active = [];
  let thinking = false;
  let errors = 0;
  const count = (key) => extra.set(key, (extra.get(key) ?? 0) + 1);
  for (const { item } of entries) {
    const kind = kindOf(item);
    if (kind === "think") {
      thinking ||= item.status === "inProgress";
      continue;
    }
    if (asking.has(item.itemId)) count(`${kind === "command" ? "command" : "action"} asking`);
    else if (item.status === "inProgress") active.push(kind);
    // O que foi recusado ou cancelado não "executou": conta à parte.
    else if (item.status === "rejected" || item.status === "cancelled") count(`${kind === "command" ? "command" : "action"} ${item.status}`);
    else {
      const sum = done.get(kind) ?? { count: 0, files: new Set(), added: 0, removed: 0 };
      const files = ["create", "write", "edit", "read"].includes(kind) ? filesOf(item) : [];
      for (const file of files) sum.files.add(relativePath(file));
      sum.count += files.length ? 0 : item.patchSummary?.files ?? 1;
      sum.added += item.patchSummary?.added ?? 0;
      sum.removed += item.patchSummary?.removed ?? 0;
      done.set(kind, sum);
      if (item.status === "failed" || item.status === "timedOut" || exitCode(item)) errors += 1;
    }
  }

  const parts = [];
  for (const [kind, sum] of done) {
    const [verb, , one, many] = PHRASES[kind];
    const total = sum.count + sum.files.size;
    const [file] = sum.files;
    const object = total === 1 && file ? h("code", { title: reveal(file) }, reveal(folderName(file)))
      : total === 1 || !many ? one : `${total} ${many}`;
    parts.push([`${verb} `, object, ...(sum.added || sum.removed ? [" ", stats(sum.added, sum.removed)] : [])]);
  }
  for (const kind of new Set(active)) {
    const [, verb, one, many] = PHRASES[kind];
    const total = active.filter((k) => k === kind).length;
    parts.push([`${verb} `, total === 1 || !many ? one : `${total} ${many}`]);
  }
  for (const [key, total] of extra) {
    const [kind, what] = key.split(" ");
    const [one, many] = kind === "command" ? ["um comando", "comandos"] : ["uma ação", "ações"];
    const feminine = kind !== "command";
    const tail = what === "asking" ? "aguardando sua aprovação"
      : `${what === "rejected" ? "recusad" : "cancelad"}${feminine ? "a" : "o"}${total === 1 ? "" : "s"}`;
    parts.push([`${total === 1 ? one : `${total} ${many}`} ${tail}`]);
  }
  if (errors) parts.push([h("span", { class: "fail" }, `${errors} com erro`)]);
  if (!parts.length) parts.push([thinking ? "pensando…" : "pensou sobre isso"]);
  parts[0][0] = typeof parts[0][0] === "string" ? parts[0][0].charAt(0).toUpperCase() + parts[0][0].slice(1) : parts[0][0];
  return {
    busy: active.length > 0 || thinking,
    nodes: parts.flatMap((part, i) => (i ? [", ", ...part] : part)),
  };
}

function groupFor(run, claimed) {
  const holder = (node) => node.parentNode?.parentNode?.matches?.("details.group") ? node.parentNode.parentNode : null;
  const nodes = run.map((entry) => entry.node);
  const rows = nodes.filter((node) => node.nodeType === 1);
  let group = nodes.map(holder).find((g) => g && !claimed.has(g));
  if (!group) {
    const origin = nodes.map(holder).find(Boolean);
    group = h("details", { class: "group" }, h("summary", {}), h("div", { class: "group-body" }));
    // O que a pessoa abriu continua à vista quando vira grupo (ou quando o grupo se divide).
    group.open = Boolean(origin?.open) || detail === "full" || rows.some((node) => node.open);
  } else if (detail !== "full" && rows.some((node) => node.open && holder(node) !== group)) group.open = true;
  claimed.add(group);
  arrange(group.lastElementChild, nodes);

  const summary = group.firstElementChild;
  const { busy, nodes: text } = groupSummary(run.filter((entry) => entry.node.nodeType === 1));
  const next = h("span", { class: "group-text" }, text);
  if (summary.firstElementChild?.innerHTML !== next.innerHTML) summary.replaceChildren(next, icon("chevron"));
  group.classList.toggle("busy", busy);
  return group;
}

function changesCard(edits, key, previous) {
  const files = new Set();
  let unnamed = 0;
  let added = 0;
  let removed = 0;
  for (const { item } of edits) {
    const named = filesOf(item);
    for (const file of named) files.add(relativePath(file).toLowerCase());
    if (!named.length) unnamed += item.patchSummary.files;
    added += item.patchSummary.added;
    removed += item.patchSummary.removed;
  }
  const total = files.size + unnamed;
  const signature = `${total}|${added}|${removed}`;
  let card = previous.get(key);
  if (!card) {
    card = h("button", { class: "changes", type: "button", "data-turn": key });
    card.addEventListener("click", () => showChanges(card.edits));
  }
  card.edits = edits.map(({ item }) => item.itemId);
  if (card.dataset.signature !== signature) {
    card.dataset.signature = signature;
    card.replaceChildren(icon("diff"), h("strong", {}, `Editou ${total} ${total === 1 ? "arquivo" : "arquivos"}`), stats(added, removed),
      h("span", { class: "changes-open" }, "Ver alterações", icon("chevron")));
  }
  return card;
}

function showChanges(itemIds) {
  if (state.workspace?.git !== false) {
    if (panelView() !== "diff") openPanel("diff");
    return;
  }
  // Pasta sem Git: o painel não tem o que mostrar; abre as alterações na própria conversa.
  if (detail === "brief") return banner("Esta pasta não usa Git. Para ver as alterações, mude o detalhe da conversa (Ctrl+O).");
  const rows = itemIds.map((id) => state.current.items.get(id)?.node).filter((node) => node?.expand);
  for (const row of rows) {
    const group = row.closest("details.group");
    if (group) group.open = true;
    row.expand();
  }
  rows[0]?.scrollIntoView({ block: "nearest" });
}

function layout() {
  const { current } = state;
  if (!current) return;
  const transcript = $("transcript");
  const stick = atBottom();
  const active = document.activeElement;
  const entries = [...current.items.values()];
  const previous = new Map([...transcript.querySelectorAll(":scope > .changes")].map((card) => [card.dataset.turn, card]));
  const claimed = new Set();
  const desired = [];
  let run = []; // ações seguidas (e os itens escondidos no meio delas)
  let loose = []; // itens escondidos depois da última ação
  let edits = [];
  let turn = "inicio";

  const flush = () => {
    if (run.filter((entry) => entry.node.nodeType === 1).length > 1) desired.push(groupFor(run, claimed));
    else desired.push(...run.map((entry) => entry.node));
    desired.push(...loose.map((entry) => entry.node));
    run = [];
    loose = [];
  };
  const endTurn = () => {
    flush();
    if (edits.length) desired.push(changesCard(edits, turn, previous));
    edits = [];
  };

  for (const entry of entries) {
    const { item, node } = entry;
    if (node.nodeType !== 1) loose.push(entry);
    else if (GROUPED.has(item.kind)) {
      run.push(...loose, entry);
      loose = [];
    } else {
      // Um recado mandado no meio do trabalho não encerra o turno.
      if (item.kind === "userMessage" && !item.steered) {
        endTurn();
        turn = item.itemId;
      } else flush();
      desired.push(node);
    }
    if (item.patchSummary && item.status === "completed") edits.push(entry);
  }
  if (current.meta.running) flush();
  else endTurn();

  const mine = new Set(entries.map((entry) => entry.node));
  const managed = [...transcript.childNodes].find((node) => mine.has(node) || node.matches?.("details.group, .changes"));
  arrange(transcript, desired, managed ?? null);
  const keep = new Set(desired);
  for (const node of transcript.querySelectorAll(":scope > details.group, :scope > .changes")) if (!keep.has(node)) node.remove();

  if (active && active !== document.activeElement && transcript.contains(active)) active.focus({ preventScroll: true });
  if (stick) stickToBottom();
}

// ---------- aprovações e perguntas ----------

const QUESTIONS = {
  shell: "Permitir que o Muse execute este comando?",
  network: "Permitir que o Muse acesse este endereço?",
  unixSocket: "Permitir que o Muse se conecte a este soquete?",
  process: "Permitir que o Muse controle este processo?",
};
const CHOICES = {
  approved: "Permitir desta vez",
  approvedForSession: "Permitir nesta conversa",
  approvedPolicyAmendment: "Permitir sempre",
  denied: "Recusar",
  deniedPolicyAmendment: "Recusar sempre",
  abort: "Recusar",
};
// Recusar à esquerda; "Permitir desta vez" por último, à direita.
const ORDER = { denied: 0, abort: 0, deniedPolicyAmendment: 0.5, approvedPolicyAmendment: 1, approvedForSession: 2, approved: 3 };
const rank = (choice) => ORDER[choice.decision] ?? 1;

function approvalText({ subject, toolName: tool, rawArgs }) {
  const { kind } = subject;
  if (kind === "shell") return [QUESTIONS.shell, subject.command];
  if (kind === "fileAccess") {
    return [subject.access === "write" ? "Permitir que o Muse altere este arquivo?" : "Permitir que o Muse leia este arquivo?", subject.path];
  }
  if (kind === "network") {
    const address = `${subject.protocol ? `${subject.protocol}://` : ""}${subject.host}${subject.port ? `:${subject.port}` : ""}`;
    return [QUESTIONS.network, subject.origin?.command ? `${address}\n\nPedido por: ${subject.origin.command}` : address];
  }
  if (QUESTIONS[kind]) return [QUESTIONS[kind], subject.path ?? subject.target ?? prettyJson(rawArgs)];
  return [`Permitir que o Muse use a ferramenta ${reveal(subject.toolName ?? tool)}?`, prettyJson(rawArgs)];
}

function approvalCard(approval) {
  const { sessionId, meta } = state.current;
  const [question, subject] = approvalText(approval);
  const stages = approval.subject.stages ?? [];
  const stage = stages[approval.requirement.sourceIndex];
  const wantsFeedback = approval.choices.some((c) => c.acceptsFeedback);
  const feedback = wantsFeedback && h("input", {
    type: "text", placeholder: "Se recusar, diga o que fazer em vez disso (opcional)", "aria-label": "Orientação ao recusar",
  });
  const labels = approval.choices.map((c) => CHOICES[c.decision]);
  const content = h("pre", { tabIndex: 0 }, reveal(subject));
  const long = h("p", { class: "long-note", hidden: true }, "O texto é longo: role dentro da caixa acima e leia até o fim antes de permitir.");
  new ResizeObserver(() => { long.hidden = content.scrollHeight <= content.clientHeight + 1; }).observe(content);
  const ordered = [...approval.choices].sort((a, b) => rank(a) - rank(b));
  const firstYes = ordered.find((choice) => rank(choice) >= 1);

  const card = h("section", { class: "card approval", "aria-label": question },
    h("h2", {}, icon("shield"), question),
    approval.fromSubagent && h("p", {}, "Pedido feito por um subagente."),
    approval.protectedWrite && h("p", {}, "Este é um arquivo protegido."),
    content,
    long,
    meta.workspaceRoot && h("p", { class: "approval-folder", title: "Pasta da conversa" }, icon("folder"), h("span", {}, reveal(meta.workspaceRoot))),
    stages.length > 1 && stage && h("p", {}, `Você está decidindo a parte ${stage.position} de ${stage.totalStages}: `, h("code", {}, reveal(stage.argv.join(" ")))),
    approval.reviewerReason && h("p", {}, `Análise automática: ${reveal(approval.reviewerReason)}`),
    feedback,
    h("div", { class: "choices" }, ordered.map((choice) => {
      const label = CHOICES[choice.decision];
      const known = labels.filter((l) => l === label).length === 1 ? label : null;
      const once = choice.decision === "approved";
      return h("button", {
        class: `button${once ? " primary" : ""}${choice === firstYes ? " first-yes" : ""}`, type: "button", title: reveal(choice.label),
        onclick: async (event) => {
          for (const b of card.querySelectorAll("button")) b.disabled = true;
          const ok = await busy(event.currentTarget, () => attempt(() => api("session/approve", {
            sessionId, approvalId: approval.approvalId, requirement: approval.requirement, choiceId: choice.choiceId,
            feedback: feedback ? feedback.value.trim() : "",
          })));
          if (!ok) {
            for (const b of card.querySelectorAll("button")) b.disabled = false;
            return;
          }
          if (rank(choice) >= 1 && approval.itemId) {
            granted.add(approval.itemId);
            const entry = state.current?.items.get(approval.itemId);
            if (entry) markRow(entry.node, entry.item);
          }
          $("input").focus();
        },
      }, known ?? reveal(choice.label),
      choice.rulePreview && h("code", {}, reveal(choice.rulePreview.replace(/^Always allow in this workspace: /, "nesta pasta: "))));
    })));
  return card;
}

function questionCard({ userInputId, questions }) {
  const { sessionId } = state.current;
  const form = h("form", { class: "card question" }, questions.map((q) => {
    const many = q.selection.mode === "multiple";
    return h("fieldset", {}, h("legend", {}, q.question),
      q.options.map((o) => h("label", { class: "option" },
        h("input", { type: many ? "checkbox" : "radio", name: q.id, value: o.label }),
        h("span", {}, o.label, o.description && h("small", {}, o.description)))),
      h("input", { type: "text", name: `${q.id}:text`, maxLength: 500, placeholder: "Ou escreva sua resposta", "aria-label": `Outra resposta para: ${q.question}` }));
  }), h("div", { class: "choices" }, h("button", { class: "button primary", type: "submit" }, "Responder")));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const answers = questions.map((q) => {
      const freeText = data.get(`${q.id}:text`).trim();
      const picked = data.getAll(q.id);
      if (freeText) return { questionId: q.id, freeText };
      if (!picked.length) return null;
      return q.selection.mode === "multiple" ? { questionId: q.id, selectedLabels: picked } : { questionId: q.id, selectedLabel: picked[0] };
    });
    if (answers.includes(null)) return banner("Responda todas as perguntas antes de enviar.");
    banner();
    busy(form.querySelector("button[type=submit]"), () => attempt(() => api("session/answer", { sessionId, userInputId, answers })));
  });
  return form;
}

let shownSession = null;

// Só recria um cartão quando o pedido muda, para não apagar o que a pessoa está digitando nele.
export function renderPending(meta) {
  if (shownSession !== (state.current?.sessionId ?? null)) {
    shownSession = state.current?.sessionId ?? null;
    stopSpeech();
    hideSelectionBar();
  }
  // Daqui em diante, o que aparecer de novo chegou ao vivo.
  if (meta && state.current) state.current.ready = true;
  const box = $("pending");
  const wanted = !meta ? [] : [
    ...meta.approvals.map((a) => [`${a.approvalId}:${a.requirement.sourceIndex}`, () => approvalCard(a)]),
    ...meta.questions.map((q) => [q.userInputId, () => questionCard(q)]),
  ];
  const have = new Map([...box.children].map((node) => [node.dataset.key, node]));
  for (const [key, node] of have) if (!wanted.some(([k]) => k === key)) node.remove();
  for (const [key, build] of wanted) {
    if (have.has(key)) continue;
    const node = build();
    node.dataset.key = key;
    box.append(node);
  }
  if (meta && state.current) for (const { item, node } of state.current.items.values()) markRow(node, item);
  return wanted.length;
}

// ---------- fim da conversa: tarefas, erro e o que está acontecendo ----------

export function todoList(todo) {
  const labels = { completed: "feita", inProgress: "em andamento", cancelled: "cancelada" };
  return h("ul", { class: "todo" }, todo.map((t) =>
    h("li", { class: t.status },
      t.status === "completed" ? icon("check") : t.status === "cancelled" ? icon("x") : h("i", { class: "todo-mark", "aria-hidden": "true" }),
      h("span", {}, t.text), h("span", { class: "sr" }, ` (${labels[t.status] ?? "pendente"})`))));
}

const runningEntry = () => [...state.current.items.values()].findLast(({ item }) => item.status === "inProgress");

function activity(entry) {
  const item = entry?.item;
  // Entre a mensagem e a primeira ação o Muse está pensando.
  if (!item) return [...state.current.items.values()].at(-1)?.item.kind === "userMessage" ? "Pensando" : "Trabalhando";
  if (item.kind === "agentMessage") return "Escrevendo";
  if (item.kind === "compaction") return "Resumindo a conversa";
  if (item.kind === "userShell") return "Executando seu comando";
  if (!GROUPED.has(item.kind)) return "Trabalhando";
  return programTool(item.tool) ?? DOING[kindOf(item)] ?? item.displayLabel?.active ?? "Usando uma ferramenta";
}

/**
 * O envio em andamento desta tela, ou null. Cada parte dele sai quando a de verdade chega: a cópia da
 * mensagem quando o Muse a devolve, o "Enviando" quando ele começa a trabalhar ou responde.
 */
export function pendingSend() {
  const pending = state.sending;
  const { current } = state;
  const shown = current ? current.sessionId : state.opening === "new" ? "new" : null;
  if (!pending || pending.key !== shown) return null;
  if (!current) return pending;
  const fresh = [...current.items.values()].filter(({ item }) => !pending.known.has(item.itemId));
  const { meta } = current;
  pending.echoed ||= fresh.some(({ item }) => item.kind === "userMessage");
  pending.answered ||= Boolean(meta.running || meta.approvals.length || meta.questions.length
    || (meta.error && meta.error !== pending.error)
    || fresh.some(({ item }) => item.kind === "agentMessage" && item.status !== "inProgress"));
  if (!pending.echoed || !pending.answered) return pending;
  state.sending = null;
  return null;
}

const elapsed = (since) => {
  const seconds = Math.floor((Date.now() - since) / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

/** Clicar na linha de andamento abre a ação em curso. */
function openRunning() {
  const node = runningEntry()?.node;
  if (!node?.expand) return;
  const group = node.closest("details.group");
  if (group) group.open = true;
  node.expand();
  node.scrollIntoView({ block: "nearest" });
}

// Os blocos do fim só são trocados quando mudam: recriar a cada aviso reiniciaria o brilho e a rolagem.
const tailParts = new Map(); // nome -> { signature, node }
const tailMark = document.createComment("fim");

function tailPart(name, signature, build) {
  const old = tailParts.get(name);
  if (old?.signature === signature) return old.node;
  const node = build();
  tailParts.set(name, { signature, node });
  return node;
}

export function renderTail() {
  const tail = $("tail");
  const meta = state.current?.meta;
  const pending = pendingSend();
  if (!meta && !pending) {
    tailParts.clear();
    return tail.replaceChildren();
  }
  const waiting = Boolean(meta?.approvals.length || meta?.questions.length);
  const todo = meta?.todo ?? [];
  const done = todo.filter((t) => t.status === "completed").length;
  // Enquanto houver envio pendente a linha não some: num recado, o trabalho anterior pode acabar antes de ele entrar.
  const sending = pending && !pending.queued ? pending : null;
  const running = meta?.running || waiting || Boolean(sending);
  // A cópia da mensagem, até a de verdade chegar. A que vai para a fila aparece na própria fila.
  const bubble = pending && !pending.echoed && !pending.queued && tailPart("sending", pending.id, () => {
    const node = userBubble(pending.item);
    node.classList.add("sending");
    return node;
  });
  const activityNode = running && tailPart("activity", String(waiting), () => h("p", { class: waiting ? "activity waiting" : "activity", role: "status" },
    h("button", { class: "activity-open", type: "button", onclick: openRunning },
      h("span", { class: "glyph", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
      h("span", { id: "activity-label", class: waiting ? "" : "shimmer" }, waiting ? "Aguardando sua resposta" : ""),
      !waiting && h("span", { id: "activity-time", class: "number" }),
      !waiting && icon("chevron"))));
  if (!activityNode) tailParts.delete("activity");
  const wanted = [
    bubble,
    todo.length > 0 && tailPart("todo", JSON.stringify(todo), () => h("section", { class: "todo-card", "aria-label": "Tarefas" },
      h("p", { class: "todo-head" }, "Tarefas", h("span", { class: "number" }, `${done} de ${todo.length}`)),
      todoList(todo))),
    meta?.error && !(sending && !sending.answered) && tailPart("error", meta.error, () => h("p", { class: "turn-error", role: "alert" }, meta.error)),
    activityNode,
  ].filter(Boolean);
  for (const node of [...tail.childNodes]) if (node !== tailMark && !wanted.includes(node)) node.remove();
  arrange(tail, wanted);
  if (activityNode && !waiting) {
    const entry = meta?.running ? runningEntry() : null;
    const label = activityNode.querySelector("#activity-label");
    const text = state.current?.stopping && meta.running ? "Parando" : meta?.running ? activity(entry) : sending.label;
    if (label.textContent !== text) label.textContent = text;
    const since = meta?.running ? state.current.runningSince : sending.since;
    activityNode.querySelector("#activity-time").textContent = elapsed(since);
    const button = activityNode.firstElementChild;
    button.disabled = !entry?.node.expand;
    button.title = entry?.item.bashTitle ?? "";
  }
  tail.append(tailMark); // os recursos (recursos/conversas.js) observam o fim para se atualizarem
  scheduleLayout();
}

/** Atualiza só o relógio, sem redesenhar o resto. */
export function tick() {
  const time = $("activity-time");
  if (!time) return;
  if (state.current?.meta.running) time.textContent = elapsed(state.current.runningSince);
  else if (state.sending) time.textContent = elapsed(state.sending.since);
}

// ---------- texto selecionado: responder citando ou perguntar de lado ----------

let selected = "";
const selectionBar = h("div", { class: "selection-bar", role: "toolbar", "aria-label": "Texto selecionado", hidden: true });
document.body.append(selectionBar);

function hideSelectionBar() {
  selectionBar.hidden = true;
}

const quoteOf = (text) => text.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

function reply() {
  insertText(`${$("input").value.trim() ? "\n\n" : ""}${quoteOf(selected)}\n\n`);
  hideSelectionBar();
}

function askAside() {
  const quote = quoteOf(selected);
  hideSelectionBar();
  getSelection().removeAllRanges();
  // Abrir de novo um painel aberto o fecharia.
  if (panelView() !== "paralela") command("paralela").run();
  const box = document.querySelector(".conv-side textarea");
  if (!box) return;
  box.value = `${quote}\n\n${box.value}`;
  box.dispatchEvent(new Event("input"));
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

function showSelectionBar() {
  const selection = getSelection();
  const text = selection.isCollapsed ? "" : selection.toString().trim();
  const inMessage = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest("#transcript .agent, #transcript .user");
  if (!text || !state.current || !inMessage(selection.anchorNode) || !inMessage(selection.focusNode)) return hideSelectionBar();
  selected = text;
  const button = (label, name, run) => h("button", { type: "button", onclick: run }, icon(name), label);
  selectionBar.replaceChildren(...[
    button("Responder", "msg-reply", reply),
    command("paralela") && button("Conversa paralela", "msg-side", askAside),
  ].filter(Boolean));
  selectionBar.hidden = false;
  const range = selection.getRangeAt(0).getBoundingClientRect();
  const size = selectionBar.getBoundingClientRect();
  const above = range.top - size.height - 8;
  selectionBar.style.top = `${above > 8 ? above : range.bottom + 8}px`;
  selectionBar.style.left = `${Math.max(8, Math.min(range.left + (range.width - size.width) / 2, innerWidth - size.width - 8))}px`;
}

selectionBar.addEventListener("pointerdown", (event) => event.preventDefault()); // clicar não desfaz a seleção
document.addEventListener("pointerup", (event) => {
  if (!selectionBar.contains(event.target)) setTimeout(showSelectionBar);
});
document.addEventListener("keyup", (event) => {
  if (event.key === "Shift") showSelectionBar();
});
document.addEventListener("selectionchange", () => {
  if (getSelection().isCollapsed) hideSelectionBar();
});
// Antes do atalho do app: com a barrinha aberta, Esc só a fecha (não para o Muse).
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || selectionBar.hidden) return;
  event.preventDefault();
  event.stopPropagation();
  hideSelectionBar();
}, true);

// ---------- descer ao fim ----------

const down = h("button", {
  class: "to-bottom", type: "button", title: "Ir para o fim", "aria-label": "Ir para o fim da conversa", hidden: true,
  onclick: () => $("scroll").scrollTo({
    top: $("scroll").scrollHeight,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  }),
}, icon("msg-down"));
$("dock").prepend(down);

const syncDown = () => { down.hidden = !state.current || atBottom(); };
$("scroll").addEventListener("scroll", () => {
  syncDown();
  hideSelectionBar();
}, { passive: true });
const resized = new ResizeObserver(syncDown);
for (const id of ["scroll", "transcript", "tail"]) resized.observe($(id));
