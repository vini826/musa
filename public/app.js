// Liga tudo: barra lateral, topo, linha abaixo da caixa, conversas, eventos e atalhos.
import {
  $, state, h, icon, ring, api, attempt, banner, busy, menu, menuItem, onRightClick, closeMenu, store, ago, samePath, folderName, EFFORTS, MODES,
} from "./base.js";
import { upsertItem, renderPending, renderTail, tick, pendingSend } from "./transcript.js";
import * as composer from "./composer.js";
import * as panel from "./panel.js";
import { registry, createUi, loadExtensions, emitChange, dispatch, runShortcut, closePage, pageOpen } from "./extensoes.js";

const VISIBLE = 5; // por pasta
const VISIBLE_RECENT = 20;
const expanded = new Set();
const collapsed = new Set(JSON.parse(store.get("collapsed", "[]")));
const GROUPS = { data: "Data", status: "Status", pasta: "Pasta", nenhum: "Nenhum" };
const SORTS = { atividade: "Última atividade", nome: "Nome" };
let groupBy = Object.hasOwn(GROUPS, store.get("groupBy", "")) ? store.get("groupBy") : "nenhum";
let sortBy = Object.hasOwn(SORTS, store.get("sortBy", "")) ? store.get("sortBy") : "atividade";
const unread = new Set(JSON.parse(store.get("unread", "[]"))); // terminaram enquanto a pessoa olhava outra
const lastStatus = new Map();
let showArchived = false;
let renaming = false;
let loaded = false; // a primeira resposta do servidor já chegou

/** Pasta criada para uma conversa sem projeto (quem sabe é o servidor). */
const isNoFolder = (folder) => Boolean(folder) && (state.overview.noFolders ?? []).some((p) => samePath(p, folder));

const currentTitle = () => {
  const { current } = state;
  if (!current) return pendingSend()?.item.text || "Nova conversa";
  const listed = state.overview.sessions.find((s) => s.sessionId === current.sessionId);
  const firstPrompt = [...current.items.values()].find(({ item }) => item.kind === "userMessage")?.item.text;
  return state.overview.names?.[current.sessionId] ?? current.meta.title ?? listed?.title ?? firstPrompt ?? "Conversa sem título";
};

// ---------- barra lateral ----------

async function setPref(sessionId, changes) {
  await attempt(async () => {
    Object.assign(state.overview, await api("prefs", { sessionId, ...changes }));
    renderSidebar();
  });
}

function setUnread(sessionId, value) {
  if (unread.has(sessionId) === value) return;
  if (value) unread.add(sessionId);
  else unread.delete(sessionId);
  store.set("unread", JSON.stringify([...unread].slice(-50)));
}

function sessionEntries(session) {
  const pinned = state.overview.pinned.includes(session.sessionId);
  const archived = state.overview.archived.includes(session.sessionId);
  const fresh = unread.has(session.sessionId);
  return [
    { label: pinned ? "Desafixar" : "Fixar", run: () => setPref(session.sessionId, { pinned: !pinned }) },
    { label: fresh ? "Marcar como lida" : "Marcar como não lida", run: () => { setUnread(session.sessionId, !fresh); renderSidebar(); } },
    { label: "Renomear", run: async () => {
      if (state.current?.sessionId !== session.sessionId) await openSession(session.sessionId);
      startRename();
    } },
    { label: archived ? "Desarquivar" : "Arquivar", hint: archived ? undefined : "Some da lista; nada é apagado", run: () => setPref(session.sessionId, { archived: !archived }) },
    ...registry.sessionMenu.map((item) => item(session)),
  ];
}

function sessionRow(session, activeId) {
  const waiting = session.attention.length > 0;
  const running = session.status === "running";
  const fresh = unread.has(session.sessionId);
  const title = session.title ?? "Conversa sem título";
  const where = session.noFolder ? "Nenhuma pasta" : folderName(session.workspaceRoot);
  const stateText = waiting ? "Precisa de você" : running ? "Rodando" : fresh ? "Não lida" : "";
  const more = h("button", {
    class: "icon-button row-more", type: "button", "aria-label": `Opções de ${title}`, "aria-haspopup": "menu",
  }, icon("more"));
  more.addEventListener("click", () => menu(more, sessionEntries(session)));
  const row = h("li", { class: "session-row", "aria-current": session.sessionId === activeId ? "true" : null },
    h("button", {
      class: "session", type: "button", onclick: () => openSession(session.sessionId),
      // Sem horário na linha: ele aparece ao passar o mouse, junto com a pasta.
      title: [title, [stateText, where, ago(session.at)].filter(Boolean).join(" · ")].join("\n"),
    },
      (waiting || running || fresh) && h("span", { class: waiting ? "mark waiting" : running ? "mark running" : "mark unread", "aria-hidden": "true" }),
      h("span", { class: "session-title" }, title),
      stateText && h("span", { class: "sr" }, stateText)),
    more);
  return onRightClick(row, more, () => sessionEntries(session));
}

/** Um grupo recolhível. `sub`: título menor, dentro de "Recentes". */
function group(key, label, { title, sessions, activeId, actions, entries, sub = false, limit = VISIBLE, empty }) {
  const open = !collapsed.has(key);
  const all = expanded.has(key);
  const shown = all ? sessions : sessions.filter((s, i) => i < limit || s.sessionId === activeId);
  const head = groupHead(key, label, title, open, sessions, actions);
  if (entries) onRightClick(head, head.firstChild, () => entries);
  return h("section", { class: sub ? "project sub" : "project" }, head,
    open && h("ul", { class: "session-list" }, shown.map((s) => sessionRow(s, activeId))),
    open && !sessions.length && empty && h("p", { class: "hint" }, empty),
    open && !all && sessions.length > shown.length && h("button", {
      class: "link more", type: "button", onclick: () => { expanded.add(key); renderSidebar(); },
    }, `Mostrar mais (${sessions.length - shown.length})`),
    open && all && sessions.length > limit && h("button", {
      class: "link more", type: "button", onclick: () => { expanded.delete(key); renderSidebar(); },
    }, "Mostrar menos"));
}

function groupHead(key, label, title, open, sessions, actions) {
  // Recolhido com algo que espera a pessoa: um ponto ao lado do título.
  const news = !open && sessions.some((s) => s.attention.length || unread.has(s.sessionId));
  return h("div", { class: "project-head" },
    h("button", {
      class: "project-name", type: "button", title, "aria-expanded": String(open),
      onclick: () => {
        if (open) collapsed.add(key);
        else collapsed.delete(key);
        store.set("collapsed", JSON.stringify([...collapsed]));
        renderSidebar();
      },
    }, h("span", {}, label), icon("chevron"), news && h("i", { class: "group-dot", title: "Há novidade" })),
    actions);
}

function setArrangement(key, value) {
  if (key === "groupBy") groupBy = value;
  else sortBy = value;
  store.set(key, value);
  renderSidebar();
}

function organizeButton() {
  const button = h("button", {
    class: "icon-button organize", type: "button", "aria-label": "Agrupar e ordenar", title: "Agrupar e ordenar", "aria-haspopup": "menu",
  }, icon("sliders"));
  button.addEventListener("click", () => menu(button, [
    { title: "Agrupar por" },
    ...Object.entries(GROUPS).map(([id, label]) => ({ label, checked: groupBy === id, run: () => setArrangement("groupBy", id) })),
    "-",
    { title: "Ordenar por" },
    ...Object.entries(SORTS).map(([id, label]) => ({ label, checked: sortBy === id, run: () => setArrangement("sortBy", id) })),
    "-",
    { label: "Redefinir", run: () => { setArrangement("groupBy", "nenhum"); setArrangement("sortBy", "atividade"); } },
  ]));
  return button;
}

/** Os grupos dentro de "Recentes", conforme a escolha da pessoa. */
function recentGroups(list, activeId) {
  const sub = { activeId, sub: true, limit: VISIBLE_RECENT };
  if (groupBy === "data") {
    const today = new Date().setHours(0, 0, 0, 0);
    const age = (s) => (new Date(s.at) >= today ? "Hoje" : new Date(s.at) >= today - 86_400_000 ? "Ontem" : "Mais antigos");
    return ["Hoje", "Ontem", "Mais antigos"].map((label) => [label, list.filter((s) => age(s) === label)])
      .filter(([, mine]) => mine.length)
      .map(([label, mine]) => group(`*data-${label}`, label, { ...sub, sessions: mine }));
  }
  if (groupBy === "status") {
    const status = (s) => (s.attention.length ? "Precisa de você" : s.status === "running" ? "Em andamento" : unread.has(s.sessionId) ? "Não lidas" : "Prontas");
    return ["Precisa de você", "Em andamento", "Não lidas", "Prontas"].map((label) => [label, list.filter((s) => status(s) === label)])
      .filter(([, mine]) => mine.length)
      .map(([label, mine]) => group(`*status-${label}`, label, { ...sub, sessions: mine }));
  }
  const groups = [];
  for (const project of state.overview.projects) {
    const mine = list.filter((s) => samePath(s.workspaceRoot, project.path));
    const start = () => newConversation(project.path);
    const remove = () => attempt(async () => {
      await api("projects/remove", { path: project.path });
      await refresh();
    });
    const actions = [
      h("button", {
        class: "icon-button", type: "button", "aria-label": `Tirar ${project.name} da lista`, title: "Tirar da lista (não apaga nada)",
        onclick: remove,
      }, icon("x")),
      project.exists && h("button", {
        class: "icon-button", type: "button", "aria-label": `Nova conversa em ${project.name}`, title: "Nova conversa nesta pasta",
        onclick: start,
      }, icon("plus")),
    ];
    groups.push(group(project.path, project.name, {
      title: project.path, sessions: mine, activeId, actions, sub: true,
      entries: [
        project.exists && { label: "Nova conversa", run: start },
        { label: "Copiar caminho da pasta", run: () => attempt(() => navigator.clipboard.writeText(project.path)) },
        "-",
        { label: "Tirar da lista", hint: "Não apaga nada", run: remove },
      ],
    }));
  }
  // As conversas sem projeto ficam juntas: cada pasta é só da conversa dela.
  const loose = list.filter((s) => s.noFolder);
  // Aparece mesmo vazio, como no Claude: é por ele que se começa uma conversa sem pasta.
  {
    const start = () => newConversation("");
    const add = h("button", {
      class: "icon-button", type: "button", "aria-label": "Nova conversa sem pasta", title: "Nova conversa sem pasta",
      onclick: start,
    }, icon("plus"));
    groups.push(group("*sem-pasta", "Nenhuma pasta", {
      title: "Conversas sem pasta de projeto", sessions: loose, activeId, actions: [add], sub: true,
      // Sem conversa nenhuma, quem fala é a dica de começo, logo abaixo.
      empty: list.length ? "Nenhuma conversa sem pasta ainda." : null,
      entries: [{ label: "Nova conversa", run: start }],
    }));
  }
  return groups;
}

/** Pasta tirada da lista leva junto as conversas dela (nada é apagado). */
function known(session) {
  const { projects, pinned } = state.overview;
  return session.noFolder || pinned.includes(session.sessionId) || session.sessionId === (state.current?.sessionId ?? state.opening)
    || projects.some((p) => samePath(p.path, session.workspaceRoot));
}

function renderSidebar() {
  const { sessions, projects, pinned, archived } = state.overview;
  const activeId = state.current?.sessionId ?? state.opening;
  const hidden = new Set(archived);
  const listed = sessions.filter((s) => known(s) && (showArchived || !hidden.has(s.sessionId) || s.sessionId === activeId));
  const byName = (a, b) => (a.title ?? "").localeCompare(b.title ?? "", "pt-BR");
  listed.sort(sortBy === "nome" ? byName : (a, b) => new Date(b.at) - new Date(a.at));
  const fixed = listed.filter((s) => pinned.includes(s.sessionId));
  const recent = listed.filter((s) => !pinned.includes(s.sessionId));
  const empty = projects.length ? "As conversas aparecem aqui." : "Escreva a primeira mensagem, ou adicione a pasta de um projeto.";

  // Antes de o servidor responder não há lista nenhuma para mostrar.
  if (!loaded) return;
  const groups = [];
  if (fixed.length) groups.push(group("*fixed", "Fixados", { title: "Conversas fixadas", sessions: fixed, activeId, limit: Infinity }));
  if (groupBy === "nenhum") {
    groups.push(group("*recent", "Recentes", {
      title: "Conversas recentes", sessions: recent, activeId, actions: organizeButton(), limit: VISIBLE_RECENT,
      empty: listed.length ? null : empty,
    }));
  } else {
    const open = !collapsed.has("*recent");
    groups.push(h("div", { class: "recent-head" }, groupHead("*recent", "Recentes", "Conversas recentes", open, recent, organizeButton())));
    if (open) {
      const inside = recentGroups(recent, activeId);
      groups.push(...inside);
      if (!listed.length) groups.push(h("p", { class: "hint" }, empty));
    }
  }
  if (archived.length) {
    groups.push(h("button", {
      class: "link more", type: "button", onclick: () => { showArchived = !showArchived; renderSidebar(); },
    }, showArchived ? "Esconder arquivadas" : `Mostrar arquivadas (${archived.length})`));
  }
  const list = $("projects");
  const scroll = list.scrollTop;
  list.replaceChildren(...groups);
  list.scrollTop = scroll;
  if (state.current || state.opening) $("new").removeAttribute("aria-current");
  else $("new").setAttribute("aria-current", "page");
  if ($("finder").open) drawFinder();
}

/** Uma conversa que estava rodando e terminou fora da vista ganha o ponto de "não lida". */
function trackUnread() {
  for (const { sessionId, status } of state.overview.sessions) {
    if (lastStatus.get(sessionId) === "running" && status !== "running" && state.current?.sessionId !== sessionId) setUnread(sessionId, true);
    lastStatus.set(sessionId, status);
  }
}

async function refresh() {
  state.overview = await api("overview");
  loaded = true;
  trackUnread();
  const { museVersion, sdkVersion, provider } = state.overview;
  $("version").textContent = `Muse Code ${museVersion}${provider ? ` (modo ${provider})` : ""}`;
  $("version").title = museVersion === sdkVersion ? ""
    : `SDK ${sdkVersion}. Versões diferentes: se algo falhar, atualize o SDK.`;
  $("account").classList.toggle("outdated", museVersion !== sdkVersion);
  const usable = state.overview.projects.filter((p) => p.exists);
  if (!state.draft.noFolder && !usable.some((p) => samePath(p.path, state.draft.project))) state.draft.project = usable[0]?.path ?? null;
  renderSidebar();
  renderBelow();
  renderTitle(); // o nome de uma conversa nova pode chegar depois de ela abrir
}

let refreshTimer;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(() => {}), 400);
}

let usage = null;
async function refreshUsage() {
  ({ usage = usage } = await api("usage").catch(() => ({})));
  // O anel fica sempre lá, ao lado do nome; o número aparece ao passar o mouse.
  const used = usage?.window.usedPercent;
  $("usage-ring").replaceChildren(ring(used ?? 0));
  $("plan").textContent = planName();
  $("account").title = used === undefined ? "Uso do plano" : limitText();
}

const planName = () => usage?.tier?.replace(/^Muse Code /, "") ?? "";
const limitText = () => (usage ? `${usage.window.usedPercent}% do limite de ${Math.round(usage.window.windowDurationMins / 60)} horas · ${resetText(usage.window.resetsAtMs).toLowerCase()}` : "");

const clock = (ms) => new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function resetText(ms) {
  if (ms - Date.now() < 86_400_000) return `Redefine às ${clock(ms)}`;
  return `Reinicia ${new Date(ms).toLocaleDateString("pt-BR", { weekday: "short" })}, ${clock(ms)}`;
}

function usageContent() {
  const line = (label, { usedPercent, resetsAtMs }) => {
    const fill = h("span", { class: usedPercent >= 80 ? "fill high" : "fill" });
    fill.style.width = `${Math.min(usedPercent, 100)}%`;
    return h("div", { class: "usage-row" }, h("span", {}, label), h("small", {}, resetText(resetsAtMs)),
      h("span", { class: "number" }, `${usedPercent}%`), h("span", { class: "track" }, fill));
  };
  if (!usage) return [h("p", { class: "hint" }, "O Muse ainda não informou o uso. Ele aparece depois da primeira resposta.")];
  return [
    line(`Limite de ${Math.round(usage.window.windowDurationMins / 60)} horas`, usage.window),
    line("Semanal", usage.weekly),
    h("p", { class: "hint" }, `Atualizado às ${clock(usage.observedAtMs)}`),
  ];
}

function usageMenu() {
  const box = h("div", {}, usageContent());
  const plan = planName();
  const opened = menu($("account"), [
    { title: plan ? `Limites de uso do plano · ${plan}` : "Limites de uso do plano" },
    box,
    "-",
    ...viewAndHelp(),
    "-",
    h("p", { class: "hint" }, $("version").textContent),
    $("version").title ? h("p", { class: "hint" }, $("version").title) : null,
  ]);
  if (opened) refreshUsage().then(() => box.replaceChildren(...usageContent()));
}

function toggleSidebar(open) {
  const narrow = matchMedia("(max-width: 860px)").matches;
  if (narrow) {
    document.body.classList.toggle("side-open", open ?? !document.body.classList.contains("side-open"));
    $("scrim").hidden = !document.body.classList.contains("side-open");
  } else {
    const closed = open === undefined ? !document.body.classList.contains("side-closed") : !open;
    document.body.classList.toggle("side-closed", closed);
    store.set("sidebar", closed ? "closed" : "open");
  }
}

const closeDrawer = () => {
  document.body.classList.remove("side-open");
  $("scrim").hidden = true;
};

// ---------- busca (Ctrl+K) ----------

let found = []; // as conversas que estão na lista
let picked = null; // sessionId realçado
const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function drawFinder() {
  const words = plain($("finder-input").value).split(/\s+/).filter(Boolean);
  const where = (s) => (s.noFolder ? "Nenhuma pasta" : folderName(s.workspaceRoot));
  const haystack = (s) => plain(`${s.title ?? "Conversa sem título"}\n${where(s)}\n${s.noFolder ? "" : s.workspaceRoot}`);
  found = state.overview.sessions.filter((s) => known(s) && words.every((word) => haystack(s).includes(word)))
    .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 50);
  if (!found.some((s) => s.sessionId === picked)) picked = found[0]?.sessionId ?? null;
  $("finder-list").replaceChildren(...found.map((session, i) => {
    const waiting = session.attention.length > 0;
    const state_ = waiting ? "Precisa de você" : session.status === "running" ? "Rodando" : unread.has(session.sessionId) ? "Não lida"
      : state.overview.archived.includes(session.sessionId) ? "Arquivada" : "";
    return h("li", {
      id: `finder-${i}`, role: "option", "data-id": session.sessionId,
      onpointermove: () => pickFound(session.sessionId), onclick: () => chooseFound(session.sessionId),
    },
      h("span", { class: "finder-title" }, session.title ?? "Conversa sem título"),
      state_ && h("span", { class: waiting ? "finder-state waiting" : "finder-state" }, state_),
      h("span", { class: "finder-where", title: session.noFolder ? undefined : session.workspaceRoot }, icon("folder"), h("span", {}, where(session))),
      h("small", {}, ago(session.at)));
  }));
  if (!found.length) $("finder-list").append(h("li", { class: "hint" }, "Nenhuma conversa encontrada."));
  markPicked();
}

function markPicked() {
  let active = "";
  for (const row of $("finder-list").children) {
    const on = row.dataset.id === picked;
    if (row.dataset.id) row.setAttribute("aria-selected", String(on));
    if (on) active = row.id;
  }
  if (active) $("finder-input").setAttribute("aria-activedescendant", active);
  else $("finder-input").removeAttribute("aria-activedescendant");
}

function pickFound(sessionId) {
  if (picked === sessionId) return;
  picked = sessionId;
  markPicked();
}

function chooseFound(sessionId) {
  $("finder").close();
  if (sessionId) openSession(sessionId);
}

function finderKeys(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
    return $("finder").close();
  }
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step && event.key !== "Enter") return;
  event.preventDefault();
  if (event.isComposing) return;
  if (!step) return chooseFound(picked);
  if (!found.length) return;
  const at = found.findIndex((s) => s.sessionId === picked);
  pickFound(found[(at + step + found.length) % found.length].sessionId);
  $("finder-list").querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function openFinder() {
  if (document.querySelector("dialog[open]")) return;
  closeMenu();
  closeDrawer();
  $("finder-input").value = "";
  picked = null;
  $("finder").querySelector(".waiting-note")?.remove();
  const note = pendingNote();
  if (note) $("finder").prepend(note);
  drawFinder();
  $("finder").showModal();
  $("finder-input").focus();
}

// ---------- o pedido do Muse nunca fica escondido ----------

/** Fecha a busca, as configurações e a ajuda: atrás delas há um pedido esperando. */
function closeWindows() {
  for (const window_ of document.querySelectorAll("#finder[open], dialog.settings[open], #help[open], dialog.confirm-delete[open], dialog.picture-zoom[open]")) window_.close();
}

/** Para uma janela aberta com um pedido já na tela. */
function pendingNote() {
  if (!document.querySelector("#pending .card, #musa-pedidos .card.esperando")) return null;
  return h("p", { class: "waiting-note" }, h("span", {}, "O Muse está esperando a sua resposta."),
    h("button", { class: "link", type: "button", onclick: closeWindows }, "Ver o pedido"));
}

// ---------- topo ----------

function renderTitle() {
  if (renaming || pageOpen()) return;
  const title = currentTitle();
  $("title").textContent = title;
  const folder = state.current?.meta.workspaceRoot;
  $("title").title = state.current ? `Clique para renomear · ${isNoFolder(folder) ? "sem pasta" : folder}` : "";
  $("title").disabled = !state.current;
  $("title-more").hidden = !state.current;
  const waiting = state.current && (state.current.meta.approvals.length || state.current.meta.questions.length);
  document.title = state.current ? `${waiting ? "(!) " : ""}${title.slice(0, 60)} · Musa` : "Musa";
}

/** As configurações e a ajuda, no menu do título, no do painel e no do rodapé. */
const viewAndHelp = () => [
  registry.settings && { label: "Configurações", keys: "Ctrl ,", run: () => registry.settings() },
  { label: "Ajuda e atalhos", keys: "Ctrl /", run: openHelp },
];

const PANEL_KEYS = { "Navegador": "Ctrl Shift B", "Conversa paralela": "Ctrl ;" };

/** O que dá para abrir no painel (cada recurso deixa o botão dele, fora da vista, no cabeçalho). */
function panelMenu(anchor, more = []) {
  const view = panel.panelView();
  const sum = panel.totals();
  const keys = (button) => /\((Ctrl[^)]*)\)/.exec(button.title)?.[1].replaceAll("+", " ") ?? PANEL_KEYS[button.getAttribute("aria-label")];
  // Escolher aqui sempre mostra: quem já está na tela continua.
  const open = (id) => view !== id && panel.openPanel(id);
  menu(anchor, [
    { title: "Abrir no painel" },
    {
      label: "Alterações", keys: "Ctrl Shift D", checked: view === "diff", run: () => open("diff"),
      extra: sum.files > 0 && h("span", { class: "patch number" }, h("span", { class: "add" }, `+${sum.added}`), h("span", { class: "del" }, `−${sum.removed}`)),
    },
    { label: "Detalhes", checked: view === "env", run: () => open("env") },
    ...[...$("header-extra").children].map((button) => {
      const shown = button.getAttribute("aria-pressed") === "true";
      const below = button.id === "terminal-toggle";
      return {
        label: button.getAttribute("aria-label"), keys: keys(button), checked: shown,
        hint: below ? "Na faixa embaixo da conversa" : undefined, run: () => (shown && !below) || button.click(),
      };
    }),
    ...more,
  ]);
}

function startRename() {
  if (!state.current) return;
  renaming = true;
  const field = $("title-input");
  field.value = currentTitle();
  $("title").hidden = true;
  field.hidden = false;
  field.focus();
  field.select();
}

async function endRename(save) {
  if (!renaming) return;
  renaming = false;
  const name = $("title-input").value.trim();
  $("title-input").hidden = true;
  $("title").hidden = false;
  if (save && name && name !== currentTitle() && state.current) {
    await setPref(state.current.sessionId, { name });
    await refresh().catch(() => {});
  }
  renderTitle();
}

const compact = () => state.current && attempt(() => api("session/compact", { sessionId: state.current.sessionId }));

function titleMenu() {
  const { sessionId } = state.current;
  const pinned = state.overview.pinned.includes(sessionId);
  const archived = state.overview.archived.includes(sessionId);
  menu($("title-more"), [
    { label: "Renomear", run: startRename },
    { label: pinned ? "Desafixar" : "Fixar", run: () => setPref(sessionId, { pinned: !pinned }) },
    { label: archived ? "Desarquivar" : "Arquivar", run: () => setPref(sessionId, { archived: !archived }) },
    "-",
    { label: "Resumir para liberar espaço", run: compact },
    { label: "Copiar a última resposta", run: () => {
      const last = [...state.current.items.values()].map(({ item }) => item).findLast((i) => i.kind === "agentMessage" && i.text);
      if (last) attempt(() => navigator.clipboard.writeText(last.text));
    } },
    ...registry.titleMenu.map((item) => item(sessionId)),
    "-",
    ...viewAndHelp(),
  ]);
}

// ---------- linha abaixo da caixa ----------

const settings = () => {
  const meta = state.current?.meta;
  return {
    modelId: meta ? meta.modelId ?? "" : state.draft.modelId,
    effort: meta ? meta.effort ?? "" : state.draft.effort,
    mode: meta ? meta.approvalMode ?? "promptUnmatched" : state.draft.mode,
  };
};

const activeModel = () => {
  const { modelId } = settings();
  return state.models.find((m) => m.id === modelId) ?? (modelId ? null : state.models.find((m) => m.isDefault));
};

/** "muse-spark-1-1" vira "Muse Spark 1.1"; um nome que já vem escrito fica como está. */
const modelName = (label) => (/\s/.test(label) ? label : label.replace(/^meta[-/]/i, "").split("-").filter(Boolean)
  .reduce((out, part) => (/^\d+$/.test(part) && /\d$/.test(out) ? `${out}.${part}` : `${out} ${part[0].toUpperCase()}${part.slice(1)}`.trim()), ""));

function renderBelow() {
  const meta = state.current?.meta;
  const folder = meta?.workspaceRoot ?? state.draft.project;
  const set = (id, ...children) => $(id).replaceChildren(...children.filter(Boolean));

  const loose = meta ? isNoFolder(folder) : !folder;
  set("folder", icon("folder"), h("span", {}, loose ? "Nenhuma pasta" : folderName(folder)), (!meta || loose) && icon("chevron"));
  $("folder").title = folder ?? "Cada conversa ganha a própria pasta, criada quando você envia a primeira mensagem";
  // Depois que a conversa começa, a pasta sai da linha (fica no título e nos detalhes); sem pasta, o chip leva aos arquivos.
  $("folder").hidden = Boolean(meta) && !loose;

  const { modelId, effort, mode } = settings();
  const model = activeModel();
  // Sem escolha, o modelo é o configurado no Muse, que o catálogo não informa: não chutar o nome.
  set("model", h("span", {}, modelId ? modelName(model?.label ?? modelId) : "Modelo padrão"));
  const efforts = model?.efforts ?? [];
  $("effort").hidden = !efforts.length;
  // Numa conversa reaberta o Muse não diz qual raciocínio está valendo; melhor não inventar.
  const shown = effort || (!meta && modelId && model?.defaultEffort);
  set("effort", h("span", {}, EFFORTS[shown] ?? (meta ? "Raciocínio" : "Raciocínio padrão")));
  set("mode", h("span", {}, MODES[mode]?.[0] ?? mode));
  $("mode").classList.toggle("loose", mode === "onRequest");
  $("mode").classList.toggle("danger", mode === "allowAll");
  const rules = $("empty-rules");
  if (rules) {
    rules.textContent = mode === "allowAll"
      ? "Permissões ignoradas: ele roda qualquer comando e altera qualquer arquivo sem perguntar."
      : mode === "plan"
      ? "Modo plano: ele só lê os arquivos do projeto e propõe um plano. Nada é alterado nem rodado até você aprovar."
      : [
        loose ? "Os arquivos ficam numa pasta só dela (Documentos, Musa); o Muse os cria e altera sem perguntar."
          : "O Muse cria e altera arquivos dentro da pasta sem perguntar.",
        mode === "onRequest" ? "Comandos isolados na pasta também rodam; o que sai dela espera sua aprovação."
          : mode === "denyUnmatched" ? "Comandos sem regra salva são recusados."
            : "Comandos esperam sua aprovação.",
      ].join(" ");
  }

  const context = meta?.context;
  const used = context?.windowTokens ? Math.round((context.usedTokens / context.windowTokens) * 100) : null;
  $("context").hidden = used === null;
  if (used !== null) {
    // Só o anel; o número fica no balão, junto do limite do plano.
    set("context", ring(used), h("span", { class: "sr" }, `Contexto ${used}% cheio`));
    $("context").title = [`Contexto ${used}% cheio`, limitText()].filter(Boolean).join("\n");
  }
}

/** Abre o aviso de "Ignorar permissões" e devolve true só se a pessoa confirmar. */
function confirmBypass() {
  const dialog = $("bypass");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

/** Troca modelo, raciocínio ou aprovação: na conversa aberta vale já; na nova, fica guardado. */
async function choose(field, value) {
  if (field === "mode" && (value === "allowAll") !== (settings().mode === "allowAll")) {
    if (state.current?.meta.running) return banner("Espere o Muse terminar (ou pare com Esc) para trocar este modo.");
    if (value === "allowAll" && !(await confirmBypass())) return;
  }
  if (state.current) {
    const name = field === "mode" ? "approvalMode" : field;
    // Trocar para certos modos reabre a conversa e leva alguns segundos: o botão fica girando.
    const chip = $(field === "modelId" ? "model" : field);
    await busy(chip, () => attempt(() => api("session/settings", { sessionId: state.current.sessionId, [name]: value })));
  } else {
    state.draft[field] = value;
    // O modo de aprovação não é lembrado: toda conversa nova começa perguntando.
    if (field !== "mode") store.set(field, value);
  }
  renderBelow();
}

function modelMenu() {
  const { modelId } = settings();
  const items = [
    !state.current && { label: "Padrão do Muse", badge: "Padrão", checked: !modelId, run: () => choose("modelId", "") },
    ...state.models.map((m) => ({
      label: modelName(m.label), tip: m.id, badge: state.current && m.isDefault && "Padrão",
      checked: m.id === modelId, run: () => choose("modelId", m.id),
    })),
  ].filter(Boolean);
  menu($("model"), [{ title: "Modelos" }, ...items.map((item, i) => ({ ...item, num: i < 9 && i + 1 }))], undefined, { className: "menu-model" });
}

/** O raciocínio como um controle deslizante: à esquerda responde mais rápido, à direita pensa mais. */
function effortMenu() {
  if ($("effort").hidden) return;
  const model = activeModel();
  const order = Object.keys(EFFORTS);
  const levels = [...(model?.efforts ?? [])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const current = settings().effort || (!state.current && model?.defaultEffort) || "";
  const say = (level) => `${EFFORTS[level] ?? level}${level === model?.defaultEffort ? " (padrão)" : ""}`;
  const name = h("strong", {}, current ? say(current) : "não informado");
  const range = h("input", { type: "range", min: "0", max: String(levels.length - 1), step: "1", "aria-label": "Esforço: de mais rápido a mais inteligente" });
  // Numa conversa reaberta o Muse não diz o nível; a bolinha para no padrão, sem afirmar nada.
  range.value = String(Math.max(0, levels.indexOf(current || model?.defaultEffort)));
  range.setAttribute("aria-valuetext", name.textContent);
  range.addEventListener("input", () => {
    name.textContent = say(levels[range.value]);
    range.setAttribute("aria-valuetext", name.textContent);
  });
  range.addEventListener("change", () => choose("effort", levels[range.value]));
  range.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      return closeMenu();
    }
    if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); // as setas são do controle
  });
  const opened = menu($("effort"), [h("div", { class: "effort" },
    h("p", { class: "effort-head" }, "Esforço: ", name),
    h("div", { class: "effort-track" }, h("span", { class: "effort-dots", "aria-hidden": "true" }, levels.map(() => h("i"))), range),
    h("p", { class: "effort-ends" }, h("span", {}, "Mais rápido"), h("span", {}, "Mais inteligente")),
    h("p", { class: "hint" }, "Com mais esforço ele pensa mais antes de responder, e gasta mais do limite."))], undefined, { className: "menu-effort" });
  if (opened) range.focus();
}

function modeMenu() {
  const { mode } = settings();
  const usual = state.overview.defaultMode ?? "promptUnmatched";
  menu($("mode"), [
    { title: "Modo" },
    ...Object.entries(MODES).map(([id, [label, hint]], i) => ({
      label, hint, num: i + 1, badge: id === usual && "Padrão", checked: id === mode, run: () => choose("mode", id),
    })),
    h("p", { class: "hint" }, "Arquivos dentro da pasta do projeto são alterados sem perguntar em qualquer modo, menos no Modo plano."),
  ], undefined, { className: "menu-mode" });
}

/** Na conversa sem pasta, o chip leva aos arquivos dela. O servidor é quem resolve qual é a pasta. */
function noFolderMenu() {
  const { sessionId, meta } = state.current;
  if (!isNoFolder(meta.workspaceRoot)) return;
  menu($("folder"), [
    { title: "Nenhuma pasta" },
    { label: "Abrir a pasta dos arquivos", hint: meta.workspaceRoot, run: () => attempt(() => api("sem-pasta/abrir", { sessionId })) },
    { label: "Copiar caminho da pasta", run: () => attempt(() => navigator.clipboard.writeText(meta.workspaceRoot)) },
  ]);
}

/** O caminho até a pasta, curto: só os dois últimos níveis acima dela. */
const shortPath = (path) => {
  const parts = path.split(/[\\/]/).filter(Boolean).slice(0, -1);
  return parts.length > 2 ? `…\\${parts.slice(-2).join("\\")}` : parts.join("\\");
};

function folderMenu() {
  if (state.current) return noFolderMenu();
  const list = h("div", { class: "folder-list" });
  const field = h("input", { type: "text", class: "menu-search", placeholder: "Procurar pasta", "aria-label": "Procurar pasta", autocomplete: "off" });

  const forget = (project) => attempt(async () => {
    await api("projects/remove", { path: project.path });
    await refresh();
    draw();
    field.focus();
  });
  const folderRow = (project) => {
    const row = h("div", { class: "menu-row" },
      menuItem({
        label: project.name, hint: shortPath(project.path), tip: project.path,
        checked: samePath(project.path, state.draft.project), run: () => newConversation(project.path),
      }),
      h("button", {
        class: "icon-button menu-remove", type: "button", title: "Tirar dos recentes (Shift+Delete). Não apaga nada",
        "aria-label": `Tirar ${project.name} dos recentes`, onclick: () => forget(project),
      }, icon("x")));
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Delete" || !event.shiftKey) return;
      event.preventDefault();
      forget(project);
    });
    return row;
  };
  function draw() {
    const wanted = field.value.trim().toLowerCase();
    const found = state.overview.projects.filter((p) => p.exists && `${p.name}\n${p.path}`.toLowerCase().includes(wanted));
    list.replaceChildren(...found.map(folderRow));
    if (!found.length) list.append(h("p", { class: "hint" }, wanted ? "Nenhuma pasta correspondente" : "Nenhuma pasta recente."));
  }
  field.addEventListener("input", draw);
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    list.querySelector(".menu-item")?.click();
  });
  draw();

  const branch = state.workspace?.git ? state.workspace.branch : null;
  const where = registry.folderMenu.map((item) => item()).filter(Boolean);
  const opened = menu($("folder"), [
    { title: "Pasta" },
    field,
    list,
    { label: "Nenhuma pasta", hint: "A conversa ganha uma pasta só dela", checked: !state.draft.project, run: () => newConversation("") },
    { label: "Escolher outra pasta…", run: pickFolder },
    ...(branch || where.length ? ["-", { title: "Onde roda" }] : []),
    branch && h("p", { class: "menu-info" }, icon("branch"), h("span", {}, "Branch atual"), h("span", { title: branch }, branch)),
    ...where,
  ], undefined, { className: "menu-folder" });
  if (opened) field.focus();
}

function contextMenu() {
  const { context } = state.current.meta;
  menu($("context"), [
    { title: "Contexto da conversa" },
    h("p", { class: "hint" }, `${context.usedTokens.toLocaleString("pt-BR")} de ${context.windowTokens.toLocaleString("pt-BR")} tokens`),
    { label: "Resumir conversa", hint: "Libera espaço mantendo o essencial", run: compact },
  ]);
}

// ---------- conversa ----------

function renderQueue() {
  const queued = state.current?.meta.queued ?? [];
  const box = $("queue");
  const pending = pendingSend();
  const going = pending?.queued && !pending.accepted ? pending : null;
  const total = queued.length + (going ? 1 : 0);
  box.hidden = !total;
  box.replaceChildren(...(total ? [
    h("p", { class: "queue-head" }, `${total} ${total === 1 ? "mensagem na fila" : "mensagens na fila"}`),
    ...queued.map((q) => h("p", { class: "queued" }, h("span", {}, q.text),
      h("button", {
        class: "icon-button", type: "button", title: "Tirar da fila e voltar para a caixa", "aria-label": "Tirar da fila",
        onclick: () => attempt(async () => {
          const { sessionId } = state.current;
          const { message } = await api("session/unqueue", { sessionId, turnId: q.turnId });
          composer.restore(sessionId, message);
        }),
      }, icon("x")))),
    going && h("p", { class: "queued" }, h("span", {}, going.item.text), h("i", { class: "spinner", title: "Enviando" })),
  ].filter(Boolean) : []));
}

function renderMeta() {
  const meta = state.current?.meta ?? null;
  renderPending(meta);
  renderTail();
  renderQueue();
  renderTitle();
  renderBelow();
  composer.refresh();
  if (panel.panelView() === "env") panel.renderPanel();
}

const nearBottom = () => $("scroll").scrollHeight - $("scroll").scrollTop - $("scroll").clientHeight < 80;
const toBottom = () => { $("scroll").scrollTop = $("scroll").scrollHeight; };

const requests = (meta) => [...meta.approvals.map((a) => a.approvalId), ...meta.questions.map((q) => q.userInputId)];

function applyPatch(message) {
  const { current } = state;
  if (!current || message.sessionId !== current.sessionId || message.rev <= current.rev) return;
  const asked = new Set(requests(current.meta));
  if (requests(message.meta).some((id) => !asked.has(id))) closeWindows();
  const stick = nearBottom();
  const wasRunning = current.meta.running;
  current.rev = message.rev;
  current.meta = message.meta;
  if (!message.meta.running) current.stopping = false;
  if (message.meta.running && !wasRunning) {
    current.runningSince = Date.now();
    composer.clearSuggestion();
  }
  message.items.forEach(upsertItem);
  renderMeta();
  if (stick) toBottom();
  if (message.items.some((i) => i.patchRef && i.status !== "inProgress")) panel.refreshWorkspaceSoon();
  if (wasRunning && !message.meta.running) {
    panel.refreshWorkspaceSoon();
    // A sugestão gasta uso: não pede com a janela escondida nem com o plano quase no fim.
    if (!message.meta.error && !document.hidden && (usage?.window.usedPercent ?? 0) < 80) composer.suggestNext();
  }
}

const showEmpty = () => $("transcript").replaceChildren(h("div", { class: "empty" },
  h("h2", {}, h("img", { src: "/icon.svg", alt: "" }), "O que vamos fazer hoje?")));

function showView(view) {
  state.current = { sessionId: view.sessionId, rev: view.rev, items: new Map(), meta: view.meta, runningSince: Date.now() };
  state.workspace = null;
  $("transcript").replaceChildren();
  $("pending").replaceChildren();
  if (view.meta.historyMissing) {
    $("transcript").append(h("p", { class: "note" }, "O histórico é grande demais para mostrar aqui. O Muse ainda se lembra dele, pode continuar."));
  }
  view.items.forEach(upsertItem);
  renderMeta();
  history.replaceState(null, "", `#${view.sessionId}`);
  state.buffer.forEach(applyPatch);
  state.buffer = [];
  toBottom();
  panel.refreshWorkspace();
  panel.renderPanel();
  emitChange();
}

async function openSession(sessionId) {
  closePage();
  if (state.current?.sessionId === sessionId && !state.opening) return closeDrawer();
  composer.saveDraft();
  setUnread(sessionId, false);
  state.opening = sessionId;
  state.current = null;
  state.buffer = [];
  state.workspace = null; // senão o painel mostra a pasta anterior enquanto esta abre
  composer.loadDraft();
  panel.renderPanel();
  renderMeta();
  $("title").textContent = state.overview.sessions.find((s) => s.sessionId === sessionId)?.title ?? "Abrindo conversa";
  $("transcript").replaceChildren(h("div", { class: "skeleton", "aria-label": "Abrindo conversa" },
    h("p", { class: "activity", role: "status" }, h("i", { class: "spinner", "aria-hidden": "true" }), h("span", { class: "shimmer" }, "Abrindo a conversa")),
    h("i"), h("i"), h("i")));
  renderSidebar();
  closeDrawer();
  banner();
  try {
    const view = await api("session/open", { sessionId });
    if (state.opening !== sessionId) return;
    state.opening = null;
    showView(view);
    $("input").focus();
  } catch (error) {
    if (state.opening !== sessionId) return;
    state.opening = null;
    newConversation();
    banner(error.message, { label: "Tentar de novo", run: () => openSession(sessionId) });
  }
  renderSidebar();
}

/** `project`: caminho de um projeto, "" para "Nenhuma pasta", ou nada para manter a escolha. */
function newConversation(project) {
  closePage();
  composer.saveDraft();
  state.opening = null;
  state.current = null;
  state.workspace = null;
  // "Nova conversa" a partir de uma conversa sem pasta não reaproveita a pasta dela.
  if (project === "" || isNoFolder(project)) Object.assign(state.draft, { project: null, noFolder: true });
  else if (project) Object.assign(state.draft, { project, noFolder: false });
  state.draft.mode = state.overview.defaultMode ?? "promptUnmatched";
  history.replaceState(null, "", location.pathname);
  showEmpty();
  renderMeta();
  renderSidebar();
  closeDrawer();
  composer.loadDraft();
  panel.refreshWorkspace();
  panel.renderPanel();
  emitChange();
  $("input").focus();
}

// A mensagem aparece na hora do clique; o Muse confirma depois. Numa conversa nova isso leva segundos.
let sendCount = 0;
const BUBBLE_LIMIT_MS = 15_000; // aceita, mas o Muse nunca a devolveu: tira a cópia para não ficar para sempre

function startPending({ text, images, skill, when }) {
  const { current } = state;
  const running = Boolean(current?.meta.running);
  const items = current ? [...current.items.keys()] : [];
  state.sending = {
    id: `enviando-${(sendCount += 1)}`,
    key: current?.sessionId ?? "new",
    label: current ? "Enviando" : "Abrindo o Muse",
    since: Date.now(),
    queued: running && (when !== "now" || Boolean(skill)),
    known: new Set(items), // o que já estava na tela; o que vier depois é a resposta a esta mensagem
    error: current?.meta.error ?? null,
    item: {
      itemId: `enviando-${sendCount}`, kind: "userMessage", status: "completed",
      text: `${skill ? `/${skill} ` : ""}${text}`.trim(),
      recordedAt: new Date().toISOString(),
      ...(images?.length && { pictures: images.map(({ mediaType, data }) => `data:${mediaType};base64,${data}`) }),
    },
  };
  return state.sending;
}

function dropPending(pending) {
  if (state.sending !== pending) return;
  state.sending = null;
  renderMeta();
}

async function send(message) {
  const pending = startPending(message);
  const fresh = !state.current;
  try {
    if (!fresh) {
      renderMeta();
      toBottom();
      const { disposition } = await api("session/send", { sessionId: state.current.sessionId, ...message });
      pending.accepted = true;
      if (disposition === "queued") dropPending(pending);
      else {
        pending.label = "Pensando";
        setTimeout(() => dropPending(pending), BUBBLE_LIMIT_MS);
        renderMeta();
      }
    } else {
      state.opening = "new";
      state.buffer = [];
      // A tela inicial sai e a conversa começa já, antes de o Muse responder.
      $("transcript").replaceChildren();
      renderMeta();
      renderSidebar();
      const { project } = state.draft;
      const view = await api("session/start", {
        ...(project ? { workspaceRoot: project } : { noFolder: true }),
        modelId: state.draft.modelId || undefined,
        effort: (activeModel()?.efforts.includes(state.draft.effort) && state.draft.effort) || undefined,
        approvalMode: state.draft.mode,
        text: message.text, images: message.images, skill: message.skill,
      });
      pending.accepted = true;
      pending.key = view.sessionId;
      pending.label = "Pensando";
      setTimeout(() => dropPending(pending), BUBBLE_LIMIT_MS);
      // A pasta acabou de nascer: a tela precisa saber disso antes da próxima atualização da lista.
      if (!project) (state.overview.noFolders ??= []).push(view.meta.workspaceRoot);
      if (state.opening === "new") {
        state.opening = null;
        showView(view);
      } else if (state.sending === pending) state.sending = null; // a pessoa foi para outra conversa
      refreshSoon();
    }
    banner();
    toBottom();
    return true;
  } catch (error) {
    if (state.sending === pending) state.sending = null;
    if (fresh && state.opening === "new") {
      state.opening = null;
      showEmpty();
      renderSidebar();
    }
    renderMeta();
    banner(error.message);
    return false;
  }
}

async function stop() {
  const { current } = state;
  if (!current || current.stopping) return;
  // "Parando" aparece já: o Muse leva um instante para soltar o que está fazendo.
  current.stopping = true;
  renderMeta();
  const ok = await attempt(async () => {
    await api("session/stop", { sessionId: current.sessionId });
    return true;
  });
  if (!ok) {
    current.stopping = false;
    renderMeta();
  }
}

// ---------- escolha de pasta ----------

let pickerPath = "";
let pickerSeq = 0;

async function browseTo(folder) {
  const seq = ++pickerSeq;
  try {
    const result = await api(`browse?path=${encodeURIComponent(folder)}`);
    if (seq !== pickerSeq) return;
    pickerPath = result.path;
    $("picker-path").value = result.path;
    $("picker-error").hidden = true;
    $("picker-choose").disabled = !result.path;
    const row = (label, path) => h("li", {}, h("button", { type: "button", onclick: () => browseTo(path) }, icon("folder"), h("span", {}, label)));
    $("picker-list").replaceChildren(
      ...(result.parent ? [row("Pasta acima", result.parent)] : []),
      ...result.folders.map((f) => row(f.name, f.path)),
      ...(result.folders.length ? [] : [h("li", { class: "hint" }, "Não há pastas aqui dentro.")]),
    );
    $("picker-list").scrollTop = 0;
  } catch (error) {
    if (seq !== pickerSeq) return;
    // Sem isto, "Usar esta pasta" escolheria a anterior, e não a que está escrita.
    $("picker-choose").disabled = true;
    $("picker-error").textContent = error.message;
    $("picker-error").hidden = false;
  }
}

function pickFolder() {
  $("picker").showModal();
  browseTo(state.draft.project ?? "");
}

// ---------- comandos e atalhos ----------

const KEY_NAMES = { Backquote: "`", Backslash: "\\", Semicolon: ";", Comma: ",", Period: ".", Slash: "/" };

/** A janela de ajuda, com os atalhos e comandos que os recursos acrescentaram. */
function openHelp() {
  const combo = (s) => [s.ctrl && "Ctrl", s.shift && "Shift", s.alt && "Alt",
    s.code ? KEY_NAMES[s.code] ?? s.code.replace(/^(Key|Digit)/, "") : s.key?.toUpperCase()].filter(Boolean).join(" ");
  const pair = (keys, text) => [h("dt", {}, h("kbd", {}, keys)), h("dd", {}, text)];
  $("help-shortcuts").replaceChildren(...registry.shortcuts.filter((s) => s.label).flatMap((s) => pair(combo(s), s.label)));
  $("help-commands").replaceChildren(...commands().flatMap((c) => pair(`/${c.name}`, c.hint)));
  $("help").showModal();
}

const commands = () => [
  { name: "nova", hint: "Começar uma conversa nova", run: () => newConversation(state.current?.meta.workspaceRoot) },
  { name: "alteracoes", hint: "Ver o que mudou nos arquivos", run: () => panel.panelView() === "diff" || panel.openPanel("diff") },
  ...(state.current ? [
    { name: "resumir", hint: "Resumir a conversa para liberar espaço", run: compact },
    { name: "renomear", hint: "Dar um nome a esta conversa", run: startRename },
  ] : []),
  { name: "modelo", hint: "Trocar o modelo", run: modelMenu },
  { name: "aprovacao", hint: "Trocar o que o Muse faz sem perguntar", run: modeMenu },
  { name: "ajuda", hint: "Ajuda e atalhos do teclado", run: openHelp },
  ...registry.commands,
];

/** Passa para a conversa de cima ou de baixo na barra lateral. */
function cycle(step) {
  const rows = [...document.querySelectorAll(".session-row")];
  if (!rows.length) return;
  const at = rows.findIndex((r) => r.getAttribute("aria-current") === "true");
  rows[(at + step + rows.length) % rows.length].querySelector(".session").click();
}

function shortcut(event) {
  if (!document.querySelector("dialog[open]") && runShortcut(event)) return;
  const ctrl = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (event.key === "Escape") {
    if (document.querySelector("dialog[open]")) return;
    if (closeMenu() || composer.escape() || closePage()) return event.preventDefault();
    if (document.body.classList.contains("side-open")) return closeDrawer();
    if (state.current?.meta.running) return stop();
    return;
  }
  if (event.altKey && !ctrl && key === "v") {
    if (!event.repeat) composer.toggleVoice();
  } else if (!ctrl) return;
  else if (!event.shiftKey && key === "n") newConversation(state.current?.meta.workspaceRoot);
  else if (!event.shiftKey && key === "k") openFinder();
  else if (!event.shiftKey && key === "b") toggleSidebar();
  else if (key === "/" || event.code === "Slash") openHelp();
  else if (event.shiftKey && key === "d") panel.openPanel("diff");
  else if (event.shiftKey && key === "e") effortMenu();
  else if (event.shiftKey && key === "i") modelMenu();
  else if (event.shiftKey && key === "m") modeMenu();
  else if (event.code === "Backslash" || event.code === "IntlBackslash") panel.closePanel();
  else if (event.key === "Tab") cycle(event.shiftKey ? -1 : 1);
  else return;
  event.preventDefault();
}

// ---------- eventos ----------

function connect() {
  const events = new EventSource("/api/events");
  let lost = false;
  events.onopen = () => {
    if (!lost) return;
    lost = false;
    banner();
    refresh().catch(() => {});
    reopen();
  };
  events.onerror = () => {
    lost = true;
    const closed = events.readyState === EventSource.CLOSED;
    banner(closed ? "A Musa foi reiniciada. Se recarregar não resolver, abra pelo atalho." : "Sem conexão com a Musa. Tentando de novo…",
      closed ? { label: "Recarregar", run: () => location.reload() } : undefined);
  };
  events.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "session") {
      if (state.opening) state.buffer.push(message);
      else applyPatch(message);
      dispatch(message); // os recursos ouvem todas as conversas abertas, não só a da tela
    } else if (message.type === "sessions") refreshSoon();
    else if (message.type === "usage") refreshUsage();
    else if (message.type !== "hostDown") dispatch(message);
    else if (message.type === "hostDown") {
      banner("O Muse Code encerrou. O histórico está salvo.", { label: "Reconectar", run: () => { banner(); reopen(); } });
    }
  };
}

function reopen() {
  const id = state.current?.sessionId;
  if (!id) return;
  state.current = null;
  openSession(id);
}

function wire() {
  composer.initComposer({ send, commands, pickFolder, modeMenu });
  panel.initPanel({ send, compact, onWorkspace: renderBelow, addMenu: panelMenu });

  $("new").addEventListener("click", () => newConversation(state.current?.meta.workspaceRoot));
  $("search-toggle").addEventListener("click", openFinder);
  $("finder-input").addEventListener("input", () => {
    picked = null;
    drawFinder();
  });
  $("finder").addEventListener("keydown", finderKeys);
  // Clique fora da caixa (no fundo escurecido) fecha.
  $("finder").addEventListener("click", (event) => event.target === $("finder") && $("finder").close());
  $("account").addEventListener("click", usageMenu);
  $("side-close").addEventListener("click", () => toggleSidebar(false));
  $("menu").addEventListener("click", () => toggleSidebar());
  $("scrim").addEventListener("click", closeDrawer);

  $("title").addEventListener("click", startRename);
  $("title-more").addEventListener("click", titleMenu);
  $("panel-toggle").addEventListener("click", () => {
    if (!panel.togglePanel()) panelMenu($("panel-toggle"), ["-", ...viewAndHelp()]);
  });
  $("title-input").addEventListener("blur", () => endRename(true));
  $("title-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") endRename(true);
    else if (event.key === "Escape") {
      event.stopPropagation();
      endRename(false);
    }
  });
  $("help-toggle").addEventListener("click", openHelp);
  // Ao fechar uma página, o título volta a ser o da conversa.
  registry.changes.push(renderTitle);

  $("folder").addEventListener("click", folderMenu);
  $("model").addEventListener("click", modelMenu);
  $("effort").addEventListener("click", effortMenu);
  $("mode").addEventListener("click", modeMenu);
  $("context").addEventListener("click", contextMenu);
  $("stop").addEventListener("click", stop);

  $("picker-form").addEventListener("submit", (event) => {
    event.preventDefault();
    browseTo($("picker-path").value.trim());
  });
  $("picker-cancel").addEventListener("click", () => $("picker").close());
  $("picker-choose").addEventListener("click", () => attempt(async () => {
    let path;
    try {
      ({ path } = await api("projects/add", { path: pickerPath }));
    } catch (error) {
      // O aviso do topo ficaria atrás desta janela.
      $("picker-error").textContent = error.message;
      $("picker-error").hidden = false;
      return;
    }
    $("picker").close();
    Object.assign(state.draft, { project: path, noFolder: false });
    await refresh();
    newConversation(path);
  }));
  $("help-close").addEventListener("click", () => $("help").close());

  document.addEventListener("keydown", shortcut);
  setInterval(tick, 1000);
}

async function boot() {
  // O endereço guarda a conversa aberta; ler antes de newConversation limpar.
  const id = location.hash.slice(1);
  state.draft.modelId = store.get("modelId", "");
  state.draft.effort = store.get("effort", "");
  if (store.get("sidebar") === "closed") document.body.classList.add("side-closed");
  wire();
  connect();
  newConversation();
  await loadExtensions(createUi({
    send, stop, newConversation, openSession, refresh, pickFolder, modelMenu,
    openPanel: panel.openPanel, closePanel: panel.closePanel, badgePanel: panel.badgePanel,
    insertText: composer.insertText, setText: composer.setText, closeWindows, pendingNote,
    usage: () => refreshUsage().then(usageContent),
  }));
  const loaded = await attempt(async () => {
    await refresh();
    return true;
  });
  if (!loaded) return;
  panel.refreshWorkspace();
  refreshUsage();
  api("models").then(({ models }) => {
    state.models = models;
    if (!models.some((m) => m.id === state.draft.modelId)) state.draft.modelId = "";
    renderBelow();
  }).catch(() => {});
  if (id) openSession(id);
}

boot();
