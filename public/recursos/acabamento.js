// Acabamento: bordas que se arrastam, nível de detalhe (Ctrl+O), escolha do microfone e avisos do Windows.
// As escolhas aparecem na janela de Configurações.
import { setDetail } from "../transcript.js";

const LEVELS = {
  brief: ["Resumido", "Só as mensagens, sem ações nem raciocínio"],
  normal: ["Normal", "Ações e raciocínio recolhidos"],
  full: ["Detalhado", "Ações e raciocínio abertos"],
};
const NEXT = { normal: "full", full: "brief", brief: "normal" }; // ordem do Ctrl+O
const MIC_ERROR = "Não consegui usar o microfone. Libere o acesso no navegador e confira se há um microfone ligado.";

let ui;

// ---------- bordas que se arrastam ----------

/** A borda esquerda do painel: arrastar, setas do teclado ou dois cliques para voltar ao normal. */
function handle({ drag, step, reset }) {
  const label = "Largura do painel";
  const node = ui.h("div", {
    class: "resize-handle resize-panel", role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": label,
    title: `${label}: arraste. Dois cliques volta ao normal.`,
  });
  const done = () => window.dispatchEvent(new Event("resize")); // quem se ajusta ao tamanho refaz as contas
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    document.body.classList.add("resizing");
    const move = (e) => drag(e.clientX);
    node.addEventListener("pointermove", move);
    node.addEventListener("lostpointercapture", () => {
      node.removeEventListener("pointermove", move);
      document.body.classList.remove("resizing");
      done();
    }, { once: true });
  });
  node.addEventListener("dblclick", () => {
    reset();
    done();
  });
  node.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? 24 : -24); // a borda anda junto com a seta
    done();
  });
  return node;
}

function resizablePanel() {
  const panel = ui.$("panel");
  const root = document.documentElement.style;
  // O painel largo (alterações, arquivos) e o estreito (detalhes) guardam cada um o seu tamanho.
  const key = () => (panel.classList.contains("diff-view") ? "panel-wide" : "panel-width");
  const set = (width) => {
    const name = key();
    root.setProperty(`--${name}`, `${Math.round(Math.max(260, width))}px`);
    const real = panel.offsetWidth; // o CSS não deixa passar do que cabe na janela
    root.setProperty(`--${name}`, `${real}px`);
    ui.store.set(name, String(real));
  };
  for (const name of ["panel-width", "panel-wide"]) {
    const saved = Number(ui.store.get(name));
    if (saved) root.setProperty(`--${name}`, `${saved}px`);
  }
  const edge = handle({
    drag: (x) => set(window.innerWidth - x),
    step: (delta) => set(panel.offsetWidth + delta),
    reset: () => {
      root.removeProperty(`--${key()}`);
      ui.store.set(key(), "");
    },
  });
  edge.hidden = true;
  document.body.append(edge);
  new ResizeObserver(() => {
    const width = panel.offsetWidth;
    edge.hidden = !width;
    edge.style.right = `${width - 4}px`;
  }).observe(panel);
}

// ---------- microfone ----------
// Aqui só se escolhe qual; quem grava e transcreve é o composer.js, que lê a escolha em "mic".

const audioInputs = async () => (await navigator.mediaDevices.enumerateDevices())
  .filter((d) => d.kind === "audioinput" && d.deviceId && !["default", "communications"].includes(d.deviceId));

async function listMics() {
  let found = await audioInputs();
  if (!found.some((d) => d.label)) {
    // Sem permissão o navegador esconde os nomes: pede uma vez e solta o microfone na hora.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    found = await audioInputs();
  }
  return found;
}

/** O navegador pode trocar o identificador do aparelho; o nome continua o mesmo. */
function followByName(mics) {
  const id = ui.store.get("mic", "");
  if (!id || mics.some((d) => d.deviceId === id)) return;
  const same = mics.find((d) => d.label && d.label === ui.store.get("micName", ""));
  if (same) ui.store.set("mic", same.deviceId);
}

function chooseMic(id, name = "") {
  ui.store.set("mic", id);
  ui.store.set("micName", name);
}

const micName = () => (ui.store.get("mic", "") && ui.store.get("micName", "")) || "Padrão do Windows";

/** Menu dos microfones. Devolve o motivo quando não dá para listar. */
async function micMenu(anchor, chosenNow = () => {}) {
  const mics = await listMics().catch(() => null);
  if (!mics) return MIC_ERROR;
  followByName(mics);
  const chosen = ui.store.get("mic", "");
  const found = mics.some((d) => d.deviceId === chosen);
  ui.closeMenu();
  ui.menu(anchor, [
    { title: "Microfone" },
    { label: "Padrão do Windows", checked: !found, run: () => { chooseMic(""); chosenNow(); } },
    ...mics.map((d, i) => {
      const name = d.label || `Microfone ${i + 1}`;
      return { label: name, checked: d.deviceId === chosen, run: () => { chooseMic(d.deviceId, name); chosenNow(); } };
    }),
    chosen && !found && ui.h("p", { class: "hint" }, `${ui.store.get("micName", "O microfone escolhido")} não está ligado; usando o padrão.`),
  ]);
}

// ---------- avisos do Windows ----------

const seen = new Map(); // sessionId -> { running, asks }

const notifying = () => ui.store.get("notify") === "on" && window.Notification?.permission === "granted";

/** Liga ou desliga. Devolve o motivo quando não deu para ligar. */
async function toggleNotifications() {
  if (notifying()) return void ui.store.set("notify", "off");
  if (!window.Notification) return "Este navegador não tem avisos do Windows.";
  // A permissão só é pedida aqui, quando a pessoa liga.
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    return "Os avisos estão bloqueados. Libere as notificações deste endereço nas configurações do navegador.";
  }
  ui.store.set("notify", "on");
  new Notification("Avisos ligados", { body: "A Musa avisa quando a janela estiver em segundo plano.", icon: "/icon.svg", tag: "muse-web" });
}

function notify(sessionId, meta, heading) {
  if (!notifying() || (!document.hidden && document.hasFocus())) return;
  const { overview } = ui.state;
  const title = overview.names?.[sessionId] ?? meta.title
    ?? overview.sessions.find((s) => s.sessionId === sessionId)?.title ?? "Conversa sem título";
  const note = new Notification(heading, { body: title.slice(0, 120), icon: "/icon.svg", tag: `muse-web:${sessionId}`, renotify: true });
  note.onclick = () => {
    window.focus();
    note.close();
    ui.openSession(sessionId);
  };
}

const asksOf = (meta) => [
  ...meta.approvals.map((a) => `aprovar:${a.approvalId}:${a.requirement?.sourceIndex}`),
  ...meta.questions.map((q) => `perguntar:${q.userInputId}`),
];

/** Compara o estado novo de uma conversa com o anterior e avisa do que mudou. */
function onSession({ sessionId, meta }) {
  const before = seen.get(sessionId);
  const asks = asksOf(meta);
  seen.set(sessionId, { running: meta.running, asks: new Set(asks) });
  const fresh = asks.filter((key) => !before?.asks.has(key));
  if (fresh.some((key) => key.startsWith("aprovar:"))) notify(sessionId, meta, "O Muse precisa da sua aprovação");
  else if (fresh.length) notify(sessionId, meta, "O Muse fez uma pergunta");
  else if (before?.running && !meta.running && !asks.length && !meta.queued?.length) {
    notify(sessionId, meta, meta.error ? "O Muse parou com um erro" : "O Muse terminou");
  }
}

// ---------- detalhe da conversa ----------

export default function (value) {
  ui = value;
  const { $, store } = ui;

  resizablePanel(); // a faixa de baixo se redimensiona no próprio terminal.js

  let level = LEVELS[store.get("detail")] ? store.get("detail") : "normal";
  const applyLevel = (next) => {
    level = next;
    store.set("detail", next);
    setDetail(next);
  };
  applyLevel(level);
  ui.setDetailLevel = applyLevel; // o Muse também pode mudar (recursos/programa.js)

  // O que a janela de Configurações (recursos/configuracoes.js) mostra e muda.
  ui.detail = { levels: LEVELS, get: () => level, set: applyLevel };
  ui.notifications = { on: notifying, toggle: toggleNotifications };
  ui.mic = { name: micName, menu: micMenu };

  ui.addShortcut({ ctrl: true, key: "o", run: () => applyLevel(NEXT[level]) });
  ui.addCommand({ name: "detalhe", hint: "Mudar o detalhe da conversa e os avisos", run: () => ui.openSettings("conversa") });
  $("mic").addEventListener("contextmenu", async (event) => {
    event.preventDefault();
    const why = await micMenu($("mic"));
    if (why) ui.banner(why);
  });
  $("mic").title = "Falar (Alt+V). Botão direito: escolher o microfone";
  audioInputs().then(followByName).catch(() => {});

  ui.on("session", onSession);
  // Uma conversa aberta já no meio do trabalho também avisa quando terminar.
  ui.onChange(() => {
    const { current } = ui.state;
    if (current && !seen.has(current.sessionId)) {
      seen.set(current.sessionId, { running: current.meta.running, asks: new Set(asksOf(current.meta)) });
    }
  });
}
