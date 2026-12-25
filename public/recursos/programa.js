// O que o Muse pede ao programa: os cartões que a pessoa confirma, o que ele abre na tela e a liberação
// de pasta para os conectores. O servidor está em recursos/programa.mjs.
import { registry } from "../extensoes.js";
import { panelView } from "../panel.js";

const PANELS = { detalhes: "env", alteracoes: "diff", arquivos: "arquivos", navegador: "navegador", tarefas: "tarefas" };
const THEMES = { claro: "light", escuro: "dark", sistema: "" };
const LEVELS = { resumido: "brief", normal: "normal", completo: "full" };
const TABS = ["conectores", "plugins", "habilidades"]; // abas de uma só página

export default function (ui) {
  const { h, api, reveal, state, store } = ui;
  const box = h("div", { id: "musa-pedidos", "aria-live": "polite" });
  ui.$("pending").before(box);

  let cards = [];
  let gate = null; // a pasta está liberada? precisa reconectar?
  let logins = new Map(); // conector -> estado da entrada
  const closed = new Set(); // cartões respondidos que a pessoa fechou
  let seq = 0;
  let reported = "";

  const sessionId = () => state.current?.sessionId ?? null;

  // ---------- tema ----------

  const theme = () => store.get("theme", "sistema");
  const applyTheme = (name) => {
    store.set("theme", name);
    document.documentElement.style.colorScheme = THEMES[name] ?? "";
  };
  applyTheme(Object.hasOwn(THEMES, theme()) ? theme() : "sistema");
  ui.theme = { get: theme, set: (name) => { applyTheme(name); report(); } }; // a escolha fica nas Configurações
  ui.addCommand({ name: "tema", hint: "Claro, escuro ou igual ao Windows", run: () => ui.openSettings("aparencia") });
  const asked = new Set(); // cartões que já chegaram à tela

  /** Conta ao servidor os comandos e a aparência, para o Muse saber o que existe. */
  function report() {
    const data = {
      comandos: registry.commands.map((c) => ({ nome: c.name, descricao: c.hint })),
      tema: theme(),
      detalhe: Object.keys(LEVELS).find((id) => LEVELS[id] === store.get("detail", "normal")) ?? "normal",
    };
    const next = JSON.stringify(data);
    if (next === reported) return;
    reported = next;
    api("programa/tela", data).catch(() => (reported = ""));
  }

  // ---------- o que está valendo ----------

  async function refresh() {
    if (state.opening) return draw();
    const mine = ++seq;
    const id = sessionId();
    const where = ui.where();
    const [status, list] = where ? await Promise.all([
      api(`programa/estado?${where}`).catch(() => null),
      id ? api(`programa/pedidos?${where}`).catch(() => null) : null,
    ]) : [null, null];
    if (mine !== seq) return;
    gate = status && { ...status, sessionId: id };
    cards = list?.pedidos ?? [];
    draw();
    // Um pedido novo não pode ficar atrás da busca ou das configurações.
    const fresh = cards.filter((c) => c.estado === "esperando" && !asked.has(c.id));
    for (const card of fresh) asked.add(card.id);
    if (fresh.length) ui.closeWindows();
    if (cards.some((c) => c.conector && c.estado === "feito" && !closed.has(c.id))) {
      const found = await api(`conectores/mcp?${where}`).catch(() => null);
      if (mine !== seq || !found) return;
      logins = new Map(found.conectores.map((c) => [c.name, c.login]));
      draw();
    }
  }

  // ---------- liberação da pasta ----------

  const dismissed = () => JSON.parse(store.get("programa-nao", "[]"));

  function confirmFolder(status) {
    const dialog = h("dialog", { class: "musa-dialog", "aria-labelledby": "musa-liberar" },
      h("h2", { id: "musa-liberar" }, "Liberar esta pasta?"),
      h("p", {}, "O Muse passa a usar o programa e os seus conectores nas conversas desta pasta. A própria pasta também ganha o direito de ligar, sem perguntar, conectores e comandos automáticos que ela trouxer. Libere só pastas suas ou em que você confia."),
      h("pre", {}, reveal(status.pasta)),
      status.traz.length
        ? [h("p", {}, "Hoje esta pasta já traz, e vai ligar:"), h("pre", {}, reveal(status.traz.join("\n")))]
        : h("p", { class: "hint" }, "Hoje a pasta não traz nada que rode sozinho. Se passar a trazer, o programa pergunta de novo."),
      h("form", { method: "dialog", class: "picker-actions" },
        h("button", { class: "button", type: "submit", value: "", autofocus: true }, "Cancelar"),
        h("button", { class: "button primary", type: "submit", value: "ok" }, "Liberar")));
    dialog.addEventListener("close", () => {
      const ok = dialog.returnValue === "ok";
      dialog.remove();
      if (!ok) return;
      ui.attempt(async () => {
        await api("programa/liberar", status.sessionId ? { sessionId: status.sessionId } : { project: status.pasta });
        await refresh();
      });
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  ui.addCommand({
    name: "liberar", hint: "Deixar o Muse usar o programa e os conectores nesta pasta",
    run: async () => {
      await refresh();
      if (gate?.estado === "liberar") confirmFolder(gate);
      else ui.banner(gate ? "Esta pasta já está liberada." : "Escolha uma pasta primeiro.");
    },
  });

  function strip() {
    if (!gate || gate.sessionId !== sessionId()) return null;
    if (gate.estado === "reconectar" && gate.sessionId) {
      return h("div", { class: "musa-strip" },
        h("span", {}, "Reconecte esta conversa para o Muse usar o programa e os conectores."),
        h("button", { class: "button", type: "button", onclick: () => reconnect() }, "Reconectar"));
    }
    if (gate.estado !== "liberar" || (!gate.mudou && dismissed().includes(gate.pasta))) return null;
    const status = gate;
    return h("div", { class: "musa-strip" },
      h("span", {}, gate.mudou
        ? "O que esta pasta roda sozinha mudou. Os conectores ficam desligados até você liberar de novo."
        : "Nesta pasta o Muse ainda não usa o programa nem os seus conectores."),
      h("button", { class: "button", type: "button", onclick: () => confirmFolder(status) }, "Liberar nesta pasta"),
      h("button", {
        class: "link", type: "button",
        onclick: () => {
          store.set("programa-nao", JSON.stringify([...dismissed(), status.pasta].slice(-50)));
          draw();
        },
      }, "Agora não"));
  }

  const reconnect = (card) => ui.attempt(async () => {
    await api("programa/reconectar", { sessionId: sessionId() });
    if (card) closed.add(card.id);
    await refresh();
  });

  // ---------- cartões ----------

  const answer = (card, aceitar) => ui.attempt(async () => {
    await api("programa/pedido", { id: card.id, aceitar });
    await refresh();
  });

  function loginArea(card) {
    if (!card.conector || card.estado !== "feito") return null;
    const login = logins.get(card.conector);
    const released = gate && gate.estado !== "liberar";
    return [
      login?.state === "esperando" && h("div", { class: "musa-login" },
        h("span", {}, "Agora entre na sua conta:"),
        login.url
          ? h("a", { class: "button primary", href: login.url, target: "_blank", rel: "noreferrer noopener" }, "Abrir a página de entrada")
          : h("span", { class: "hint" }, "preparando o endereço…")),
      login?.state === "esperando" && login.url && h("pre", {}, reveal(login.url)),
      login?.state === "ok" && h("p", {}, "Entrada feita."),
      login?.state === "erro" && h("p", { class: "hint" }, `${login.message} Se o serviço não pede conta, está tudo certo. Senão, entre pela tela Conectores.`),
      released && h("div", { class: "choices" },
        h("button", { class: "button", type: "button", onclick: () => reconnect(card) }, "Usar nesta conversa"),
        h("span", { class: "hint" }, "Reconecta a conversa. Faça depois de entrar na conta.")),
    ];
  }

  /** Um valor que não cabe na caixa avisa que há mais para ler antes de clicar. */
  function value(text) {
    const content = h("pre", { tabIndex: 0 }, reveal(text));
    const more = h("p", { class: "long-note", hidden: true }, "O texto é longo: role dentro da caixa acima e leia até o fim antes de decidir.");
    new ResizeObserver(() => { more.hidden = content.scrollHeight <= content.clientHeight + 1; }).observe(content);
    return [content, more];
  }

  function cardNode(card) {
    const done = { feito: card.mensagem ?? "Feito.", recusado: "Você recusou. Nada foi feito.", falhou: card.mensagem }[card.estado];
    return h("section", { class: `card approval musa-card ${card.estado}`, "data-id": card.id },
      h("h2", {}, reveal(card.titulo)),
      card.linhas.flatMap((line) => [h("p", { class: "musa-label" }, line.rotulo), ...value(line.valor)]),
      card.estado === "esperando" && card.avisos.map((text) => h("p", { class: "hint" }, text)),
      card.estado === "esperando" && h("div", { class: "choices" },
        h("button", { class: "button primary", type: "button", onclick: () => answer(card, true) }, card.botao),
        h("button", { class: "button", type: "button", onclick: () => answer(card, false) }, "Recusar")),
      card.estado === "fazendo" && h("p", { class: "hint" }, "Fazendo…"),
      done && h("p", { class: card.estado === "falhou" ? "fail" : "musa-done" }, reveal(done)),
      loginArea(card),
      done && h("button", {
        class: "link", type: "button",
        onclick: () => {
          closed.add(card.id);
          draw();
        },
      }, "Fechar"));
  }

  function draw() {
    const scroll = box.scrollTop;
    const mine = cards.filter((c) => c.sessionId === sessionId() && !closed.has(c.id));
    box.replaceChildren(...[strip(), ...mine.map(cardNode)].filter(Boolean));
    box.scrollTop = scroll;
  }

  // ---------- o que o Muse abre ----------

  const actions = {
    tela({ nome }) {
      if (TABS.includes(nome)) registry.commands.find((c) => c.name === nome).run();
      else if (registry.pages.has(nome)) ui.openPage(nome);
      else throw new Error("Essa tela não existe nesta versão.");
    },
    painel({ nome }) {
      const id = PANELS[nome];
      if (id !== "env" && id !== "diff" && !registry.panels.has(id)) throw new Error("Esse painel não existe nesta versão.");
      ui.closePage();
      if (panelView() !== id) ui.openPanel(id);
    },
    arquivo({ caminho }) {
      ui.openFile(caminho);
    },
    endereco({ endereco }) {
      ui.openInBrowser(endereco);
    },
    aparencia({ tema, detalhe }) {
      if (tema) applyTheme(tema);
      if (detalhe) ui.setDetailLevel(LEVELS[detalhe]);
      report();
    },
  };

  ui.on("programa:acao", (message) => {
    // Só a tela que está mostrando esta conversa atende: nada muda por baixo de outra.
    if (state.opening || sessionId() !== message.sessionId) return;
    let mensagem = "";
    try {
      actions[message.acao](message);
    } catch (error) {
      mensagem = error.message;
    }
    api("programa/feito", { id: message.id, ok: !mensagem, mensagem }).catch(() => {});
  });

  ui.on("programa:pedidos", (message) => {
    if (message.sessionId === sessionId()) refresh();
  });
  ui.on("conectores:entrada", () => {
    if (cards.some((c) => c.conector)) refresh();
  });

  let running = false;
  ui.on("session", (message) => {
    if (message.sessionId !== sessionId()) return;
    // Terminou de responder: a pasta pode ter mudado (um .mcp.json novo, por exemplo).
    if (running && !message.meta.running) refresh();
    running = message.meta.running;
  });
  ui.onChange(() => {
    running = state.current?.meta.running ?? false;
    report();
    refresh();
  });
  window.addEventListener("focus", () => refresh());
  setTimeout(report, 1500); // depois que todos os recursos registraram os comandos
}
