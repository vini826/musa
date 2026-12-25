// Encaixes para os recursos em public/recursos/. Cada um exporta `default (ui) => {}`. Ver docs/recursos.md.
import { $, state, h, icon, ring, api, attempt, banner, menu, onRightClick, closeMenu, store, reveal, ago, samePath, folderName } from "./base.js";

export const registry = {
  commands: [], plus: [], titleMenu: [], sessionMenu: [], folderMenu: [], shortcuts: [],
  events: new Map(), changes: [], panels: new Map(), pages: new Map(),
  settings: null, // abre a janela de Configurações (recursos/configuracoes.js)
};

let openedPage = null;

export const pageOpen = () => openedPage;

export function closePage() {
  if (!openedPage) return false;
  const { page, cleanup } = openedPage;
  openedPage = null;
  try {
    cleanup?.();
  } catch (error) {
    console.error(error);
  }
  $("page").hidden = true;
  $("page").replaceChildren();
  document.body.classList.remove("page-open");
  page.button?.removeAttribute("aria-current");
  emitChange();
  return true;
}

export function openPage(id) {
  const page = registry.pages.get(id);
  if (!page) return;
  closePage();
  openedPage = { page };
  document.body.classList.add("page-open");
  document.body.classList.remove("side-open");
  $("scrim").hidden = true;
  $("page").hidden = false;
  $("title").textContent = page.label;
  $("title").disabled = true;
  $("title-more").hidden = true;
  page.button?.setAttribute("aria-current", "page");
  openedPage.cleanup = page.render($("page"));
}

export function emitChange() {
  for (const listener of registry.changes) {
    try {
      listener();
    } catch (error) {
      console.error(error);
    }
  }
}

export function dispatch(message) {
  for (const listener of registry.events.get(message.type) ?? []) listener(message);
}

const matches = (event, s) =>
  (event.ctrlKey || event.metaKey) === Boolean(s.ctrl) && event.shiftKey === Boolean(s.shift) && event.altKey === Boolean(s.alt)
  && (s.code ? event.code === s.code : event.key.toLowerCase() === s.key);

export function runShortcut(event) {
  const found = registry.shortcuts.find((s) => matches(event, s));
  if (!found) return false;
  event.preventDefault();
  found.run();
  return true;
}

function addIcon(name, d) {
  const ns = "http://www.w3.org/2000/svg";
  const symbol = document.createElementNS(ns, "symbol");
  symbol.id = `i-${name}`;
  symbol.setAttribute("viewBox", "0 0 20 20");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  symbol.append(path);
  document.querySelector(".sprite").append(symbol);
}

/** `core` são as ações do programa, passadas pelo app.js. */
export function createUi(core) {
  return {
    // peças prontas
    $, h, icon, ring, api, attempt, banner, menu, onRightClick, closeMenu, store, reveal, ago, samePath, folderName, state,
    addIcon,
    ...core,
    /** Pasta da conversa aberta, ou a escolhida para uma nova. */
    folder: () => state.current?.meta.workspaceRoot ?? state.draft.project,
    /** Parâmetro de consulta que o servidor entende em `context.rootFor`. */
    where: () => (state.current ? `sessionId=${encodeURIComponent(state.current.sessionId)}`
      : state.draft.project ? `project=${encodeURIComponent(state.draft.project)}` : null),

    addCommand: (command) => registry.commands.push(command), // { name, hint, run }
    addPlusItem: (entry) => registry.plus.push(entry), // entrada de menu, ou função que devolve uma
    addTitleMenuItem: (fn) => registry.titleMenu.push(fn), // (sessionId) => entrada | null
    addSessionMenuItem: (fn) => registry.sessionMenu.push(fn), // (session) => entrada | null
    addFolderMenuItem: (fn) => registry.folderMenu.push(fn), // () => entrada | null, no fim do menu de pasta
    addShortcut: (shortcut) => registry.shortcuts.push(shortcut), // { key|code, ctrl, shift, alt, run, label: aparece na ajuda }
    onChange: (listener) => registry.changes.push(listener), // mudou de conversa, pasta ou página
    on: (type, listener) => registry.events.set(type, [...(registry.events.get(type) ?? []), listener]),

    /** Página inteira, com item na barra lateral. `render(container)` pode devolver uma função de limpeza. */
    addPage({ id, label, icon: name, render }) {
      const button = h("button", { class: "nav", type: "button", "data-page": id, onclick: () => openPage(id) }, icon(name), h("span", {}, label));
      $("nav-extra").append(button);
      registry.pages.set(id, { id, label, render, button });
    },
    openPage,
    closePage,

    /** Aba do painel da direita, escolhida no "+" dele ou no menu do topo. `render(body)` é chamado ao abrir e quando muda a conversa. */
    addPanel({ id, label, icon: name, render, wide = false }) {
      const button = h("button", {
        class: "icon-button", type: "button", title: label, "aria-label": label, "aria-pressed": "false",
        onclick: () => core.openPanel(id),
      }, icon(name));
      $("header-extra").append(button);
      registry.panels.set(id, { id, label, icon: name, render, wide, button });
    },

    /** Faixa embaixo da conversa (por exemplo, o terminal). */
    drawer: () => $("drawer"),
  };
}

export async function loadExtensions(ui) {
  const { recursos = [] } = await api("recursos").catch(() => ({}));
  for (const { name, css } of recursos) {
    if (css) document.head.append(h("link", { rel: "stylesheet", href: `/recursos/${name}.css` }));
    try {
      const module = await import(`/recursos/${name}.js`);
      await module.default(ui);
    } catch (error) {
      console.error(`Recurso ${name}:`, error);
      banner(`Uma parte da Musa não carregou: ${name}.`);
    }
  }
}
