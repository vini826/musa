// Terminal embutido: faixa embaixo da conversa, com várias abas. Os programas rodam no servidor
// (recursos/terminal.mjs) e continuam rodando com a faixa fechada ou a página recarregada.
const HEIGHT = 280;
const MIN_HEIGHT = 120;
const PIECE = 64 * 1024; // o que vai em cada envio de texto colado

// As 16 cores que os programas usam, ajustadas para dar para ler no tema claro e no escuro.
const COLORS = {
  dark: {
    black: "#3b4448", red: "#f08078", green: "#7ec995", yellow: "#dcc06c", blue: "#7fb0ee", magenta: "#cf9be0", cyan: "#6fcbd0", white: "#d5dbdc",
    brightBlack: "#7d898d", brightRed: "#ff9c93", brightGreen: "#98deac", brightYellow: "#f0d68a", brightBlue: "#9fc6fa", brightMagenta: "#e2b4f0", brightCyan: "#8ee0e4", brightWhite: "#f5f8f8",
  },
  light: {
    black: "#22282b", red: "#b3261e", green: "#1e7a43", yellow: "#8a6100", blue: "#1f5fb0", magenta: "#8a3a9c", cyan: "#11707a", white: "#6b7578",
    brightBlack: "#566165", brightRed: "#c9372c", brightGreen: "#228a4c", brightYellow: "#9a6d00", brightBlue: "#2b6fc4", brightMagenta: "#9d47b0", brightCyan: "#14808b", brightWhite: "#353d40",
  },
};

export default function (ui) {
  const { h, icon, api, banner, store, state, samePath, folderName } = ui;
  ui.addIcon("terminal", "M3.5 4h13A1 1 0 0 1 17.5 5v10a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5.5 7.5 8 10l-2.5 2.5M10 12.5h4.5");

  const views = new Map(); // id -> { term, el, root, seq, exit, ... }
  let active = null;
  let xterm = null; // bibliotecas, carregadas só no primeiro uso
  let server = { shell: "PowerShell" };
  let source = null; // fluxo de saída
  let keyName = "`";
  let lastFolder = ui.folder();

  const drawer = ui.drawer();
  drawer.classList.add("terminal-drawer");
  const handle = h("div", {
    class: "terminal-resize", role: "separator", tabIndex: 0, "aria-orientation": "horizontal",
    "aria-label": "Altura do terminal (arraste ou use as setas)",
  });
  const tabs = h("div", { class: "terminal-tabs", role: "tablist", "aria-label": "Terminais abertos" });
  const add = h("button", { class: "icon-button", type: "button", "aria-label": "Novo terminal", onclick: () => create() }, icon("plus"));
  const shut = h("button", {
    class: "icon-button terminal-hide", type: "button", "aria-label": "Esconder o terminal", title: "Esconder (o que está rodando continua)",
    onclick: () => hide(),
  }, icon("chevron"));
  const body = h("div", { class: "terminal-body" });
  drawer.append(handle, h("div", { class: "terminal-bar" }, tabs, add, shut), body);

  const button = h("button", {
    class: "icon-button", type: "button", id: "terminal-toggle", "aria-label": "Terminal", "aria-pressed": "false", onclick: () => toggle(),
  }, icon("terminal"));
  ui.$("header-extra").append(button);

  const helpKey = h("kbd", {}, "Ctrl `");
  ui.$("help").querySelector("dl")?.append(h("dt", {}, helpKey), h("dd", {}, "Abrir ou fechar o terminal"));

  function nameKey() {
    button.title = `Terminal (Ctrl+${keyName})`;
    helpKey.textContent = `Ctrl ${keyName}`;
  }
  nameKey();
  // No teclado brasileiro a tecla à esquerda do 1 é o apóstrofo, não a crase.
  navigator.keyboard?.getLayoutMap().then((map) => {
    keyName = map.get("Backquote") ?? keyName;
    nameKey();
  }).catch(() => {});

  const isToggle = (event) => (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === "Backquote";

  // Teclas digitadas no terminal são dele: Esc não pode parar o Muse, Ctrl+K não pode abrir a procura.
  drawer.addEventListener("keydown", (event) => {
    if (!isToggle(event)) event.stopPropagation();
  });

  // ---------- bibliotecas e cores ----------

  function stylesheet(href) {
    return new Promise((resolve) => {
      const link = h("link", { rel: "stylesheet", href, onload: resolve, onerror: resolve });
      document.head.append(link);
    });
  }

  let loading = null;
  function load() {
    loading ??= Promise.all([
      import("/vendor/xterm.mjs"), import("/vendor/xterm-fit.mjs"), import("/vendor/xterm-links.mjs"), stylesheet("/vendor/xterm.css"),
    ]).then(([core, fit, links]) => {
      xterm = { Terminal: core.Terminal, FitAddon: fit.FitAddon, WebLinksAddon: links.WebLinksAddon };
    }).catch((error) => {
      loading = null;
      console.error(error);
      throw new Error("Não consegui carregar o terminal. Instale a Musa de novo para baixar o que falta.");
    });
    return loading;
  }

  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const probe = h("span", { class: "terminal-probe" });
  drawer.append(probe);
  /** Uma cor do tema do Muse Web no formato que o xterm entende. */
  function color(name) {
    probe.style.color = `var(${name})`;
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = getComputedStyle(probe).color;
    paint.fillRect(0, 0, 1, 1);
    return `#${[...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  }

  const darkTheme = matchMedia("(prefers-color-scheme: dark)");
  function theme() {
    const [accent, ink, side] = [color("--accent"), color("--ink"), color("--side")];
    return {
      ...COLORS[darkTheme.matches ? "dark" : "light"],
      background: side, foreground: ink, cursor: accent, cursorAccent: side, selectionBackground: `${accent}55`,
      scrollbarSliderBackground: `${ink}1f`, scrollbarSliderHoverBackground: `${ink}40`, scrollbarSliderActiveBackground: `${ink}55`,
    };
  }
  darkTheme.addEventListener("change", () => {
    for (const view of views.values()) view.term.options.theme = theme();
  });

  // ---------- abas ----------

  function renderTabs() {
    const count = new Map();
    tabs.replaceChildren(...[...views.values()].map((view) => {
      const folder = folderName(view.root) || server.shell;
      const number = (count.get(folder) ?? 0) + 1; // duas abas na mesma pasta: a segunda ganha "2"
      count.set(folder, number);
      const name = number > 1 ? `${folder} ${number}` : folder;
      return h("div", { class: `terminal-tab${view === active ? " active" : ""}${view.exit === null ? "" : " ended"}` },
        h("button", {
          class: "terminal-name", type: "button", role: "tab", "aria-selected": String(view === active), "aria-label": name,
          title: `${server.shell} em ${view.root}`, onclick: () => activate(view, true),
        }, icon("terminal"), h("span", {}, folder), number > 1 && h("b", {}, number)),
        h("button", {
          class: "icon-button terminal-close", type: "button", "aria-label": `Encerrar o terminal ${name}`, title: "Encerrar este terminal",
          onclick: () => close(view),
        }, icon("x")));
    }));
    add.title = `Novo terminal em ${folderName(ui.folder()) || "sua pasta de usuário"}`;
  }

  function makeView({ id, root, cols, rows }) {
    const el = h("div", { class: "terminal-view", role: "tabpanel", hidden: true });
    body.append(el);
    const term = new xterm.Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      fontSize: 13, cursorBlink: true, scrollback: 3000, minimumContrastRatio: 4.5, theme: theme(), windowsPty: server.windowsPty,
      ...(cols ? { cols, rows } : {}),
    });
    const fitter = new xterm.FitAddon();
    term.loadAddon(fitter);
    // Ctrl+clique abre um endereço que apareceu na tela (o do site em teste, por exemplo).
    term.loadAddon(new xterm.WebLinksAddon((event, uri) => {
      if (event.ctrlKey || event.metaKey) window.open(uri, "_blank", "noopener,noreferrer");
    }));
    const view = { id, root, cols, rows, term, fitter, el, seq: undefined, exit: null, creating: false, ready: undefined };
    term.onData((data) => type(view, data));
    term.attachCustomKeyEventHandler((event) => keys(term, event));
    views.set(id, view);
    return view;
  }

  /** Copiar e colar como no terminal do Windows: Ctrl+C copia se houver seleção, senão interrompe. */
  function keys(term, event) {
    if (isToggle(event)) return false;
    if (event.type !== "keydown" || !(event.ctrlKey || event.metaKey) || event.altKey) return true;
    const key = event.key.toLowerCase();
    if (key === "c" && (event.shiftKey || term.hasSelection())) {
      event.preventDefault();
      if (term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => banner("O navegador não deixou copiar. Use o botão direito."));
        term.clearSelection();
      }
      return false;
    }
    return key !== "v"; // em Ctrl+V quem cola é o navegador
  }

  function activate(view, focus) {
    active = view;
    for (const other of views.values()) other.el.hidden = other !== view;
    renderTabs();
    if (drawer.hidden) return;
    if (!view.term.element) view.term.open(view.el);
    fit(view);
    if (focus) view.term.focus();
  }

  function destroy(view) {
    if (!views.has(view.id)) return;
    const order = [...views.values()];
    const at = order.indexOf(view);
    views.delete(view.id);
    typed.delete(view.id);
    const hadFocus = view.el.contains(document.activeElement);
    view.term.dispose();
    view.el.remove();
    if (active !== view) return renderTabs();
    active = null;
    const next = order[at + 1] ?? order[at - 1];
    if (next) return activate(next, hadFocus);
    renderTabs();
    disconnect();
    hide();
  }

  async function close(view) {
    destroy(view);
    await view.ready;
    api("terminal/close", { id: view.id }).catch((error) => banner(error.message));
  }

  let creating = false;
  async function create() {
    if (creating) return;
    creating = true;
    let view;
    try {
      await load();
      const where = Object.fromEntries(new URLSearchParams(ui.where() ?? ""));
      view = makeView({ id: crypto.randomUUID(), root: ui.folder() ?? "" });
      view.creating = true;
      let done;
      view.ready = new Promise((resolve) => { done = resolve; });
      activate(view, true); // já na tela, para nascer do tamanho certo
      const { cols, rows } = view.term;
      try {
        const info = await api("terminal/create", { id: view.id, ...where, cols, rows });
        Object.assign(view, { root: info.root, cols: info.cols, rows: info.rows });
      } finally {
        view.creating = false;
        done();
      }
      if (!views.has(view.id)) return; // fechada enquanto abria
      renderTabs();
      connect();
      fit(view);
    } catch (error) {
      if (view) destroy(view);
      banner(error.message);
      if (!views.size) hide();
    } finally {
      creating = false;
    }
  }

  // ---------- tamanho ----------

  function fit(view) {
    if (!view || !views.has(view.id) || drawer.hidden || view.el.hidden || !view.term.element) return;
    const size = view.fitter.proposeDimensions();
    if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return;
    view.fitter.fit();
    const { cols, rows } = view.term;
    if (view.creating || view.exit !== null || (cols === view.cols && rows === view.rows)) return;
    Object.assign(view, { cols, rows });
    api("terminal/resize", { id: view.id, cols, rows }).catch(() => {});
  }

  let fitTimer;
  new ResizeObserver(() => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fit(active), 60);
  }).observe(body);

  const main = drawer.parentElement;
  let height = Number(store.get("terminal-height")) || HEIGHT;
  function setHeight(value) {
    height = Math.round(Math.min(Math.max(value, MIN_HEIGHT), Math.max(MIN_HEIGHT, main.clientHeight - 220)));
    drawer.style.setProperty("--terminal-height", `${height}px`);
    handle.setAttribute("aria-valuenow", height);
  }
  let drag = null;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = { y: event.clientY, height: drawer.getBoundingClientRect().height };
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag) setHeight(drag.height + drag.y - event.clientY);
  });
  handle.addEventListener("lostpointercapture", () => {
    if (drag) store.set("terminal-height", String(height));
    drag = null;
  });
  handle.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowUp" ? 24 : event.key === "ArrowDown" ? -24 : 0;
    if (!step) return;
    event.preventDefault();
    setHeight(drawer.getBoundingClientRect().height + step);
    store.set("terminal-height", String(height));
  });

  // ---------- o que se digita ----------

  const typed = new Map(); // id -> texto esperando envio
  let sending = false;

  function type(view, data) {
    if (view.exit !== null) {
      if (data === "\r") close(view);
      return;
    }
    typed.set(view.id, (typed.get(view.id) ?? "") + data);
    pump();
  }

  /** Um envio de cada vez, juntando o que foi digitado enquanto isso: a ordem nunca se perde. */
  async function pump() {
    if (sending) return;
    sending = true;
    while (typed.size) {
      const id = typed.keys().next().value;
      await views.get(id)?.ready;
      const text = typed.get(id);
      if (text === undefined) continue;
      let cut = Math.min(PIECE, text.length);
      if (cut < text.length && /[\ud800-\udbff]/.test(text[cut - 1])) cut -= 1; // não partir um emoji ao meio
      if (cut < text.length) typed.set(id, text.slice(cut));
      else typed.delete(id);
      try {
        await api("terminal/input", { id, data: text.slice(0, cut) });
      } catch (error) {
        typed.delete(id);
        banner(error.message);
      }
    }
    sending = false;
  }

  // ---------- o que chega ----------

  function ended(view, code) {
    if (view.exit !== null) return;
    view.exit = code;
    view.term.write(`\r\n\x1b[90mO terminal encerrou (código ${code}). Aperte Enter para fechar a aba.\x1b[0m\r\n`);
    renderTabs();
  }

  function receive(message) {
    if (message.type === "list") {
      for (const view of [...views.values()]) if (!view.creating && !message.ids.includes(view.id)) destroy(view);
      return;
    }
    let view = views.get(message.id);
    if (message.type === "removed") {
      if (view) destroy(view);
    } else if (message.type === "sync") {
      if (!view) {
        view = makeView(message);
        if (active) renderTabs();
        else activate(view);
      }
      view.root = message.root;
      // Depois de uma reconexão sem novidades, a tela fica como está (inclusive a rolagem).
      if (view.seq !== message.seq) {
        view.seq = message.seq;
        view.exit = null;
        Object.assign(view, { cols: message.cols, rows: message.rows });
        view.term.write("", () => view.term.resize(message.cols, message.rows));
        view.term.write(`\x1bc${message.screen}`, () => fit(view));
      }
      if (message.exit !== null) ended(view, message.exit);
      renderTabs();
    } else if (view && message.type === "data") {
      if (message.seq <= view.seq) return;
      view.seq = message.seq;
      view.term.write(message.data);
    } else if (view && message.type === "exit") ended(view, message.exit);
  }

  function connect() {
    if (source || document.hidden || !views.size) return;
    source = new EventSource("/api/terminal/stream");
    source.onmessage = ({ data }) => receive(JSON.parse(data));
    source.onerror = () => {
      if (source?.readyState === EventSource.CLOSED) source = null;
    };
  }

  function disconnect() {
    source?.close();
    source = null;
  }

  // Aba do navegador escondida solta a conexão; ao voltar, pede a tela de novo.
  document.addEventListener("visibilitychange", () => (document.hidden ? disconnect() : connect()));

  /** Acerta as abas com o que o servidor tem (depois de recarregar, ou abertas em outra janela). */
  async function reconcile() {
    const list = await api("terminal/list");
    server = list;
    if (list.terminals.length) await load();
    const ids = list.terminals.map((t) => t.id);
    for (const view of [...views.values()]) if (!view.creating && !ids.includes(view.id)) destroy(view);
    for (const t of list.terminals) if (!views.has(t.id)) makeView(t);
    return list.terminals.length;
  }

  // ---------- abrir e fechar ----------

  function reveal() {
    drawer.hidden = false;
    button.setAttribute("aria-pressed", "true");
    store.set("terminal-open", "1");
    setHeight(height);
  }

  async function show() {
    reveal();
    try {
      await reconcile();
      await load();
    } catch (error) {
      hide();
      banner(error.message);
      return;
    }
    if (drawer.hidden) return;
    // Como cada conversa tem a sua pasta: mostra o terminal dela, ou abre um se ainda não houver.
    const folder = ui.folder();
    const here = (view) => view && view.exit === null && (!folder || samePath(view.root, folder));
    const view = here(active) ? active : [...views.values()].find(here);
    if (!view) return create();
    activate(view, true);
    connect();
  }

  function hide() {
    const hadFocus = drawer.contains(document.activeElement);
    drawer.hidden = true;
    button.setAttribute("aria-pressed", "false");
    store.set("terminal-open", "0");
    if (hadFocus) ui.$("input").focus();
  }

  const toggle = () => (drawer.hidden ? show() : hide());

  ui.addShortcut({ ctrl: true, code: "Backquote", run: toggle });
  ui.addCommand({ name: "terminal", hint: "Abrir ou fechar o terminal", run: toggle });
  ui.onChange(() => {
    const folder = ui.folder();
    if (folder === lastFolder) return;
    lastFolder = folder;
    const there = [...views.values()].find((view) => samePath(view.root, folder));
    if (there && !drawer.hidden && !samePath(active?.root, folder)) activate(there);
    else renderTabs();
  });

  // Recarregou a página com o terminal aberto: volta como estava, sem criar nenhum novo.
  if (store.get("terminal-open") === "1") {
    reconcile().then((count) => {
      if (!count) return;
      reveal();
      activate(active ?? views.values().next().value);
      connect();
    }).catch(() => {});
  }
}
