// Painel da direita, um só, com abas: detalhes, alterações (com comentários por linha) e os dos recursos.
import { $, state, h, icon, api, attempt, reveal } from "./base.js";
import { todoList } from "./transcript.js";
import { registry } from "./extensoes.js";

let view = null; // a aba na tela ("env", "diff" ou o id de um recurso); null = painel fechado
const tabs = []; // as abas abertas; continuam guardadas com o painel fechado
let last = null; // a última vista, para o botão do topo reabrir
let drawnView = null; // aba de recurso já desenhada: "id|pasta|conversa"
let seq = 0;
let timer;
let hooks;
const byFolder = new Map(); // pasta -> Map de "arquivo:tipo:linha" para { file, line, code, text }
let drawnRoot; // pasta do que está desenhado
let sending = false;
const closed = new Set(); // arquivos que a pessoa recolheu

export const panelView = () => view;

/** Os comentários ainda não enviados da pasta que está na tela. */
function comments() {
  const root = state.workspace?.root ?? "";
  if (!byFolder.has(root)) byFolder.set(root, new Map());
  return byFolder.get(root);
}

const OWN = { env: { label: "Detalhes", icon: "details" }, diff: { label: "Alterações", icon: "diff" } };
const info = (id) => OWN[id] ?? registry.panels.get(id);

function show(next) {
  view = next;
  if (view) {
    if (!tabs.includes(view)) tabs.push(view);
    last = view;
  }
  $("panel").hidden = !view;
  $("panel").classList.toggle("diff-view", view === "diff" || Boolean(registry.panels.get(view)?.wide));
  for (const [id, extra] of registry.panels) extra.button.setAttribute("aria-pressed", String(view === id));
  $("env-toggle").setAttribute("aria-pressed", String(view === "env"));
  $("diff-toggle").setAttribute("aria-pressed", String(view === "diff"));
  $("panel-toggle").setAttribute("aria-pressed", String(Boolean(view)));
  drawnView = null;
  renderPanel();
  if (view) refreshWorkspace();
}

/** Botões e atalhos: abre a aba; se ela já está na tela, fecha o painel. */
export const openPanel = (next) => show(view === next ? null : next);

export function closePanel() {
  if (!view) return false;
  show(null);
  return true;
}

/** O botão do topo: fecha, ou reabre onde estava. Devolve false quando não há aba nenhuma para mostrar. */
export function togglePanel() {
  if (closePanel()) return true;
  if (!tabs.length) return false;
  show(tabs.includes(last) ? last : tabs.at(-1));
  return true;
}

function closeTab(id) {
  const at = tabs.indexOf(id);
  if (at < 0) return;
  tabs.splice(at, 1);
  if (view === id) show(tabs[at] ?? tabs[at - 1] ?? null);
  else renderBar();
}

/** Ponto de aviso na aba e no botão do topo (tarefa rodando, pergunta esperando). */
export function badgePanel(id, on) {
  const button = registry.panels.get(id)?.button;
  if (!button || button.classList.contains("tem-tarefa") === on) return;
  button.classList.toggle("tem-tarefa", on);
  if (view) renderBar();
}

/** A faixa de cima do painel: abas, "+", atualizar e fechar. */
function tabBar() {
  const list = h("div", { class: "panel-tabs", role: "tablist", "aria-label": "Abas do painel" }, tabs.map((id) => {
    const { label, icon: name } = info(id);
    const sum = id === "diff" ? totals() : null;
    const waiting = registry.panels.get(id)?.button.classList.contains("tem-tarefa");
    const tab = h("div", { class: ["panel-tab", id === view && "active", waiting && "tem-tarefa"].filter(Boolean).join(" ") },
      h("button", {
        class: "panel-tab-name", type: "button", role: "tab", "data-tab": id, title: label,
        "aria-selected": String(id === view), tabIndex: id === view ? 0 : -1,
        onclick: () => id !== view && show(id),
      }, icon(name), h("span", { class: "label" }, label), sum?.files > 0 && counts(sum)),
      h("button", {
        class: "icon-button panel-tab-close", type: "button", title: "Fechar esta aba", "aria-label": `Fechar a aba ${label}`,
        onclick: () => closeTab(id),
      }, icon("x")));
    tab.addEventListener("auxclick", (event) => event.button === 1 && closeTab(id));
    return tab;
  }));
  list.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    show(tabs[(tabs.indexOf(view) + step + tabs.length) % tabs.length]);
    $("panel").querySelector('[role="tab"][aria-selected="true"]')?.focus();
  });
  const add = h("button", {
    class: "icon-button panel-add", type: "button", title: "Abrir outra aba", "aria-label": "Abrir outra aba", "aria-haspopup": "menu",
  }, icon("plus"));
  add.addEventListener("click", () => hooks.addMenu(add));
  return h("div", { class: "panel-bar" }, list, add, h("span", { class: "panel-space" }),
    OWN[view] && h("button", { class: "icon-button", type: "button", title: "Atualizar", "aria-label": "Atualizar", onclick: refreshWorkspace }, icon("refresh")),
    h("button", { class: "icon-button", type: "button", title: "Fechar o painel (Ctrl+\\)", "aria-label": "Fechar painel", onclick: closePanel }, icon("panel")));
}

/** Refaz só a faixa de cima: o que está aberto embaixo não é tocado. */
function renderBar() {
  const old = $("panel").querySelector(":scope > .panel-bar");
  if (!old || !view) return;
  const focused = old.contains(document.activeElement);
  const fresh = tabBar();
  old.replaceWith(fresh);
  if (focused) fresh.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  fresh.querySelector(".panel-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function query() {
  if (state.opening) return null;
  if (state.current) return `sessionId=${encodeURIComponent(state.current.sessionId)}`;
  if (state.draft.project) return `project=${encodeURIComponent(state.draft.project)}`;
  return null;
}

export async function refreshWorkspace() {
  const where = query();
  const mine = ++seq;
  const result = where ? await api(`workspace?${where}`).catch(() => null) : null;
  if (mine !== seq) return;
  const same = JSON.stringify(result) === JSON.stringify(state.workspace);
  state.workspace = result;
  hooks.onWorkspace();
  if (!same) renderPanel();
}

export function refreshWorkspaceSoon() {
  clearTimeout(timer);
  timer = setTimeout(refreshWorkspace, 700);
}

export function totals() {
  const files = state.workspace?.files ?? [];
  return files.reduce((sum, f) => ({ files: sum.files + 1, added: sum.added + f.added, removed: sum.removed + f.removed }),
    { files: 0, added: 0, removed: 0 });
}

const counts = ({ added, removed }) =>
  h("span", { class: "patch number" }, h("span", { class: "add" }, `+${added}`), " ", h("span", { class: "del" }, `−${removed}`));

const section = (title, ...children) => h("section", { class: "block" }, h("h3", {}, title), ...children);
const row = (name, value) => h("p", { class: "pair" }, h("span", {}, name), h("span", { title: value }, value));

function envView() {
  const space = state.workspace;
  const meta = state.current?.meta;
  const folder = meta?.workspaceRoot ?? state.draft.project;
  const sum = totals();
  const { context } = meta ?? {};
  const used = context?.windowTokens ? Math.round((context.usedTokens / context.windowTokens) * 100) : null;
  return [
    section("Ambiente",
      row("Onde roda", "Este computador"),
      row("Pasta", folder ?? "Nenhuma"),
      space?.git && row("Branch", space.branch ?? "sem branch"),
      row("Instruções", space?.instructions.length ? space.instructions.join(", ") : "nenhum AGENTS.md nem CLAUDE.md")),
    section("Alterações",
      !space ? h("p", { class: "hint" }, "Sem pasta escolhida.")
        : !space.git ? h("p", { class: "hint" }, "Esta pasta não usa Git, então não dá para juntar as alterações aqui. Elas aparecem na conversa.")
          : !sum.files ? h("p", { class: "hint" }, "Nada diferente do último commit.")
            : h("button", { class: "button wide", type: "button", onclick: () => openPanel("diff") },
              `${sum.files} ${sum.files === 1 ? "arquivo" : "arquivos"}`, counts(sum))),
    meta?.todo.length > 0 && section("Tarefas", todoList(meta.todo)),
    used !== null && section("Contexto",
      h("p", { class: "hint" }, `${used}% usado (${context.usedTokens.toLocaleString("pt-BR")} de ${context.windowTokens.toLocaleString("pt-BR")} tokens)`),
      h("button", { class: "button wide", type: "button", disabled: meta.running, onclick: () => hooks.compact() }, "Resumir conversa")),
  ];
}

// ---------- alterações ----------

function commentEditor(key, file, line, lineNode) {
  if (lineNode.nextElementSibling?.classList.contains("comment")) {
    return lineNode.nextElementSibling.querySelector("textarea")?.focus();
  }
  const mine = comments();
  const area = h("textarea", { rows: 2, placeholder: "O que mudar nesta linha?", "aria-label": `Comentário na linha ${line.new ?? line.old}` });
  area.value = mine.get(key)?.text ?? "";
  const box = h("div", { class: "comment" }, area,
    h("div", { class: "choices" },
      h("button", {
        class: "button", type: "button",
        onclick: () => {
          mine.delete(key);
          box.remove();
          renderFooter();
        },
      }, "Apagar"),
      h("span", { class: "hint" }, "Ctrl+Enter envia todos")));
  area.addEventListener("input", () => {
    if (area.value.trim()) mine.set(key, { file, line: line.new ?? line.old, code: line.text, text: area.value.trim() });
    else mine.delete(key);
    renderFooter();
  });
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      sendComments();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      if (!area.value.trim()) box.remove();
      else area.blur();
    }
  });
  lineNode.after(box);
  return box;
}

function fileBody(file) {
  const body = h("div", { class: "lines" });
  if (file.binary) body.append(h("p", { class: "hint" }, "Arquivo que não é texto (ou grande demais)."));
  for (const hunk of file.hunks) {
    body.append(h("p", { class: "hunk" }, hunk.header));
    for (const line of hunk.lines) {
      const key = `${file.path}:${line.type}:${line.new ?? line.old}`;
      const node = h("div", { class: `line ${line.type}` },
        h("button", {
          type: "button", class: "gutter", title: "Comentar esta linha",
          "aria-label": `Comentar a linha ${line.new ?? line.old}`,
          onclick: () => commentEditor(key, file.path, line, node)?.querySelector?.("textarea")?.focus(),
        }, String(line.new ?? line.old)),
        h("code", {}, reveal(line.text) || " "));
      body.append(node);
      if (comments().has(key)) queueMicrotask(() => commentEditor(key, file.path, line, node));
    }
  }
  return body;
}

function fileBlock(file, open) {
  const node = h("details", { class: "diff-file", open: open && !closed.has(file.path) },
    h("summary", {}, icon("chevron"), h("span", { class: "diff-name", title: file.path }, file.path),
      file.isNew && h("span", { class: "tag" }, "novo"), counts(file)));
  let built = false;
  const build = () => {
    if (built || !node.open) return;
    built = true;
    node.append(fileBody(file));
  };
  node.addEventListener("toggle", () => {
    if (node.open) closed.delete(file.path);
    else closed.add(file.path);
    build();
  });
  build();
  return node;
}

async function sendComments() {
  const mine = comments();
  if (!mine.size || sending) return;
  const batch = [...mine];
  const list = batch
    .map(([, c]) => `- ${c.file}, linha ${c.line}: ${c.text}\n  Trecho: \`${c.code.trim().slice(0, 160)}\``)
    .join("\n");
  sending = true;
  renderFooter();
  const ok = await attempt(() => hooks.send({ text: `Comentários sobre as alterações:\n${list}`, when: "queue" }));
  sending = false;
  if (!ok) return renderFooter();
  for (const [key, comment] of batch) if (mine.get(key) === comment) mine.delete(key);
  document.activeElement?.blur(); // senão o painel acha que ainda há um comentário sendo escrito
  renderPanel();
}

function renderFooter() {
  const footer = $("comment-bar");
  if (!footer) return;
  const { size } = comments();
  footer.hidden = !size;
  footer.replaceChildren(h("button", { class: "button primary wide", type: "button", disabled: sending, onclick: sendComments },
    `Enviar ${size} ${size === 1 ? "comentário" : "comentários"}`));
}

function diffView() {
  const space = state.workspace;
  if (!space && !state.current && !state.opening && !state.draft.project) {
    return [h("p", { class: "hint" }, "A pasta desta conversa é criada quando você enviar a primeira mensagem. As alterações aparecem aqui.")];
  }
  if (!space) return [h("p", { class: "hint" }, "Lendo a pasta…")];
  if (!space.git) {
    return [h("p", { class: "hint" }, "Esta pasta não usa Git, então não dá para juntar as alterações aqui. Elas aparecem na própria conversa, dentro de cada ação do Muse.")];
  }
  if (!space.files.length) return [h("p", { class: "hint" }, "Nada diferente do último commit.")];
  let budget = 800;
  return [
    h("p", { class: "hint" }, "Tudo o que está diferente do último commit. Clique no número de uma linha para comentar."),
    ...space.files.map((file) => {
      const size = file.hunks.reduce((n, hunk) => n + hunk.lines.length, 0);
      const open = size <= budget;
      if (open) budget -= size;
      return fileBlock(file, open);
    }),
    space.more > 0 && h("p", { class: "hint" }, `Mais ${space.more} arquivos novos não estão na lista.`),
  ];
}

/** Aba de um recurso: redesenha só quando abre ou muda a conversa, para não perder o que há nela. */
function renderExtra(panel, extra) {
  const key = `${view}|${state.current?.sessionId ?? ""}|${state.current?.meta.workspaceRoot ?? state.draft.project ?? ""}`;
  if (key === drawnView && panel.querySelector(".panel-body")) return renderBar();
  drawnView = key;
  const body = h("div", { class: "panel-body", role: "tabpanel", "aria-label": extra.label });
  panel.replaceChildren(tabBar(), body);
  panel.querySelector(".panel-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  extra.render(body);
}

export function renderPanel() {
  const panel = $("panel");
  if (!view) {
    drawnView = null;
    return panel.replaceChildren();
  }
  const extra = registry.panels.get(view);
  if (extra) return renderExtra(panel, extra);
  drawnView = null;
  const scroll = panel.querySelector(".panel-body")?.scrollTop ?? 0;
  // Não redesenhar enquanto a pessoa escreve um comentário.
  const writing = panel.contains(document.activeElement) && document.activeElement.matches(".comment textarea");
  if (view === "diff" && writing && drawnRoot === state.workspace?.root) return renderBar();
  drawnRoot = state.workspace?.root;
  const inBar = panel.querySelector(".panel-bar")?.contains(document.activeElement);
  panel.replaceChildren(
    tabBar(),
    h("div", { class: "panel-body", role: "tabpanel", "aria-label": OWN[view].label }, (view === "env" ? envView() : diffView()).filter(Boolean)),
    h("div", { id: "comment-bar", hidden: true }),
  );
  if (inBar) panel.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  panel.querySelector(".panel-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  panel.querySelector(".panel-body").scrollTop = scroll;
  if (view === "diff") renderFooter();
}

export function initPanel(value) {
  hooks = value;
  $("env-toggle").addEventListener("click", () => openPanel("env"));
  $("diff-toggle").addEventListener("click", () => openPanel("diff"));
  window.addEventListener("focus", refreshWorkspaceSoon);
}
