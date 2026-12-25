// Peças usadas pela interface inteira.
export const $ = (id) => document.getElementById(id);

/** O que está na tela agora. `current`: { sessionId, rev, items: Map, meta, runningSince } */
export const state = {
  overview: { sessions: [], projects: [], pinned: [], archived: [] },
  models: [],
  current: null,
  opening: null, // o que está sendo aberto; atualizações chegam em `buffer` até lá
  buffer: [],
  workspace: null,
  sending: null, // mensagem que já está na tela mas o Muse ainda não confirmou (public/app.js)
  // project null = "Nenhuma pasta". noFolder: a pessoa escolheu assim, então não trocar pelo primeiro projeto.
  draft: { project: null, noFolder: false, modelId: "", effort: "", mode: "promptUnmatched" },
};

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && !key.startsWith("aria") && key !== "popover") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/** Anel de porcentagem (uso do plano e contexto). */
export function ring(percent) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", percent >= 80 ? "ring high" : "ring");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  for (const part of ["back", "value"]) {
    const circle = document.createElementNS(ns, "circle");
    for (const [key, value] of Object.entries({ cx: 10, cy: 10, r: 7, class: part, pathLength: 100 })) {
      circle.setAttribute(key, value);
    }
    if (part === "value") circle.setAttribute("stroke-dasharray", `${Math.max(0, Math.min(percent, 100))} 100`);
    svg.append(circle);
  }
  return svg;
}

// Caracteres invisíveis ou que invertem o texto poderiam disfarçar um comando no pedido de aprovação.
// Fim de linha do Windows some; um "\r" solto no meio fica visível, porque o PowerShell o lê como nova linha.
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e007f}]/gu;
export const reveal = (text) =>
  String(text ?? "").replace(/\r(?=\n|$)/g, "").replace(INVISIBLE, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);

// A faixa no topo: um pedido que demora nunca deixa a tela com cara de travada.
// Ficam de fora as consultas que o programa faz sozinho, para ela não piscar à toa.
const QUIET = /^(usage|overview|workspace|models|skills|files|voz|session\/suggest|tarefas\/(lista|rotinas$)|terminal\/(input|resize)|programa\/(estado|pedidos|tela|feito)|atualizacao\/estado)/;
const SLOW_MS = 300;
let waiting = 0;
let slowTimer;

function trackWait(path) {
  if (QUIET.test(path)) return () => {};
  waiting += 1;
  slowTimer ??= setTimeout(() => { $("progress").hidden = false; }, SLOW_MS);
  return () => {
    waiting -= 1;
    if (waiting) return;
    clearTimeout(slowTimer);
    slowTimer = undefined;
    $("progress").hidden = true;
  };
}

/** Põe o botão girando enquanto o trabalho dele não termina. */
export async function busy(node, work) {
  node.classList.add("busy");
  node.setAttribute("aria-busy", "true");
  try {
    return await work();
  } finally {
    node.classList.remove("busy");
    node.removeAttribute("aria-busy");
  }
}

export async function api(path, body, options) {
  const done = trackWait(path);
  try {
    return await request(path, body, options);
  } finally {
    done();
  }
}

async function request(path, body, options) {
  let response;
  try {
    response = await fetch(`/api/${path}`, options ?? (body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  } catch {
    throw new Error("O servidor da Musa não respondeu. Confira se ele ainda está rodando.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export function banner(message, action) {
  const box = $("banner");
  box.hidden = !message;
  box.replaceChildren(...(message ? [
    h("span", {}, message),
    action && h("button", { class: "button", type: "button", onclick: action.run }, action.label),
    h("button", { class: "icon-button", type: "button", "aria-label": "Fechar aviso", onclick: () => banner() }, icon("x")),
  ].filter(Boolean) : []));
}

export async function attempt(work) {
  try {
    return await work();
  } catch (error) {
    banner(error.message);
    return undefined;
  }
}

export const store = {
  get(key, fallback) {
    try {
      return localStorage.getItem(`muse-web:${key}`) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`muse-web:${key}`, value);
    } catch {
      // sem armazenamento no navegador: a escolha vale só até fechar
    }
  },
};

const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto", style: "narrow" });
export function ago(iso) {
  const minutes = Math.round((new Date(iso) - Date.now()) / 60000);
  if (minutes > -1) return "agora";
  if (minutes > -60) return relative.format(minutes, "minute");
  if (minutes > -1440) return relative.format(Math.round(minutes / 60), "hour");
  if (minutes > -43200) return relative.format(Math.round(minutes / 1440), "day");
  return new Date(iso).toLocaleDateString("pt-BR");
}

export const samePath = (a, b) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
export const folderName = (path) => (path ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";

export function relativePath(file) {
  const plain = (file ?? "Arquivo").replace(/^\\\\\?\\/, "");
  const root = `${state.current?.meta.workspaceRoot}\\`;
  return plain.toLowerCase().startsWith(root.toLowerCase()) ? plain.slice(root.length) : plain;
}

export function parseArgs(args) {
  try {
    const value = JSON.parse(args);
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function prettyJson(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export const EFFORTS = {
  none: "Sem raciocínio", minimal: "Mínimo", low: "Baixo", medium: "Médio",
  high: "Alto", xhigh: "Muito alto", max: "Máximo", ultra: "Ultra",
};
export const MODES = {
  promptUnmatched: ["Perguntar antes de comandos", "Cada comando sem regra salva espera sua resposta"],
  plan: ["Modo plano", "Só lê e propõe um plano. Não altera arquivos nem roda comandos"],
  onRequest: ["Perguntar só ao sair da pasta", "Roda comandos isolados na pasta sem perguntar"],
  denyUnmatched: ["Recusar comandos sem regra", "Não roda nada que você ainda não liberou"],
  allowAll: ["Ignorar permissões", "Roda qualquer comando, em qualquer pasta, sem perguntar"],
};

// ---------- menus suspensos ----------

let openedMenu;

export function closeMenu() {
  if (!openedMenu) return false;
  const { box, anchor, outside } = openedMenu;
  openedMenu = undefined;
  document.removeEventListener("pointerdown", outside, true);
  const hadFocus = box.contains(document.activeElement);
  box.remove();
  anchor.setAttribute("aria-expanded", "false");
  if (hadFocus) anchor.focus();
  return true;
}

/**
 * Uma linha de menu. `badge` é um selo ("Padrão"), `num` o número que a escolhe pelo teclado,
 * `extra` um nó antes da marca. `checks`: o menu tem marcas, então reserva o lugar delas à direita.
 */
export function menuItem(entry, checks = entry.checked !== undefined) {
  return h("button", {
    class: entry.danger ? "menu-item danger" : "menu-item", type: "button", role: "menuitem",
    title: entry.tip, "data-num": entry.num,
    onclick: () => {
      closeMenu();
      entry.run();
    },
  },
  h("span", { class: "menu-text" }, entry.label,
    entry.badge && h("span", { class: "menu-badge" }, entry.badge),
    entry.hint && h("small", {}, entry.hint)),
  entry.extra,
  entry.keys && h("kbd", {}, entry.keys),
  checks && h("span", { class: "menu-check" }, entry.checked && icon("check")),
  entry.num && h("span", { class: "menu-num", "aria-hidden": "true" }, String(entry.num)));
}

/**
 * `entries`: { label, hint, checked, danger, keys, run } | { title } | "-" | um nó pronto.
 * `at` ({ x, y }) abre no mouse, para o botão direito. `className` muda a largura.
 */
export function menu(anchor, entries, at, { className = "" } = {}) {
  if (!at && openedMenu?.anchor === anchor) return closeMenu();
  closeMenu();
  const checks = entries.some((e) => e && !(e instanceof Node) && e.checked !== undefined);
  const box = h("div", { class: `menu ${className}`.trim(), role: "menu", popover: "manual" }, entries.filter(Boolean).map((entry) => {
    if (entry === "-") return h("hr");
    if (entry instanceof Node) return entry;
    if (entry.title) return h("p", { class: "menu-title" }, entry.title);
    return menuItem(entry, checks);
  }));
  box.addEventListener("keydown", (event) => {
    const items = [...box.querySelectorAll(".menu-item")];
    const at = items.indexOf(document.activeElement);
    const numbered = /^[1-9]$/.test(event.key) && !event.target.matches("input") && !event.ctrlKey && !event.altKey
      && box.querySelector(`.menu-item[data-num="${event.key}"]`);
    if (event.key === "ArrowDown") items[(at + 1) % items.length]?.focus();
    else if (event.key === "ArrowUp") items[(at - 1 + items.length) % items.length]?.focus();
    else if (event.key === "Escape") closeMenu();
    else if (numbered) numbered.click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  // Dentro de uma janela, o menu vai dentro dela: fora, ele ficaria sem clique.
  (anchor.closest("dialog[open]") ?? document.body).append(box);
  box.showPopover();
  const from = at ? { left: at.x, top: at.y, bottom: at.y - 6 } : anchor.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  const below = from.bottom + 6;
  const above = from.top - size.height - 6;
  // Perto da caixa de mensagem e no rodapé da barra, os menus abrem para cima.
  const up = !at && Boolean(anchor.closest("#dock, .side-bottom"));
  const top = (up && above >= 8) || below + size.height > innerHeight - 8 ? Math.max(8, above) : below;
  box.style.top = `${top}px`;
  box.style.left = `${Math.max(8, Math.min(from.left, innerWidth - size.width - 8))}px`;
  const outside = (event) => {
    if (!box.contains(event.target) && (at || !anchor.contains(event.target))) closeMenu();
  };
  document.addEventListener("pointerdown", outside, true);
  anchor.setAttribute("aria-expanded", "true");
  openedMenu = { box, anchor, outside };
  box.querySelector("button")?.focus();
  return true;
}

/** Menu do botão direito num item da tela. Pelo teclado (tecla Menu) não há mouse: abre embaixo do item. */
export function onRightClick(node, anchor, entries) {
  node.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    menu(anchor, entries(), event.button === 2 ? { x: event.clientX, y: event.clientY } : undefined);
  });
  return node;
}
