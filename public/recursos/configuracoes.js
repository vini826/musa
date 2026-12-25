// Janela de Configurações (pelo rodapé da barra ou Ctrl+,): o que ficava espalhado, num lugar só.
// Nada aqui mexe no modo de aprovação: "Ignorar permissões" nunca é uma opção guardada.
import { registry } from "../extensoes.js";
import { suggestionsOn, toggleSuggestions } from "../composer.js";

const SECTIONS = { geral: "Geral", aparencia: "Aparência", conversa: "Conversa", voz: "Voz", notificacoes: "Notificações", apagadas: "Conversas apagadas", uso: "Uso" };
// Largura da coluna (o texto e mais 20 de cada lado) e tamanho do texto das mensagens.
const WIDTHS = { estreita: ["Estreita", 696], media: ["Média", 816], larga: ["Larga", 936] };
const SIZES = { pequeno: ["Pequeno", 14], padrao: ["Padrão", 15], grande: ["Grande", 17] };
const THEMES = { claro: ["Claro"], escuro: ["Escuro"], sistema: ["Igual ao Windows"] };

const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export default function (ui) {
  const { $, h, icon, api, store } = ui;
  let dialog = null;

  // ---------- aparência guardada ----------

  const chosen = (key, options, usual) => (Object.hasOwn(options, store.get(key, "")) ? store.get(key) : usual);
  const width = () => chosen("width", WIDTHS, "estreita");
  const size = () => chosen("text-size", SIZES, "padrao");
  function applyLook() {
    const root = document.documentElement.style;
    root.setProperty("--column", `${WIDTHS[width()][1]}px`);
    root.setProperty("--text-size", `${SIZES[size()][1]}px`);
  }
  applyLook();

  // ---------- controles ----------

  /** Botões lado a lado, um só marcado. */
  function segmented(label, options, current, set) {
    const group = h("div", { class: "segmented", role: "group", "aria-label": label }, Object.entries(options).map(([id, [name]]) => h("button", {
      type: "button", "data-value": id, "aria-pressed": String(id === current),
      onclick: () => {
        set(id);
        for (const button of group.children) button.setAttribute("aria-pressed", String(button.dataset.value === id));
      },
    }, name)));
    return group;
  }

  /** Chave de ligar e desligar. `flip` devolve o motivo quando não deu para mudar. */
  function toggle(label, read, flip, problem) {
    const button = h("button", { class: "switch", type: "button", role: "switch", "aria-label": label, "aria-checked": String(read()) }, h("i"));
    button.addEventListener("click", async () => {
      button.disabled = true;
      const why = await flip();
      button.disabled = false;
      button.setAttribute("aria-checked", String(read()));
      if (problem) {
        problem.textContent = why ?? "";
        problem.hidden = !why;
      }
    });
    return button;
  }

  const problemLine = () => h("p", { class: "setting-problem", role: "alert", hidden: true });
  const action = (label, run) => h("button", { class: "button", type: "button", onclick: run }, label);

  // ---------- o que há em cada seção ----------

  const SETTINGS = [
    {
      section: "geral", title: "Pasta das conversas sem pasta", words: "documentos musa arquivos abrir",
      hint: "Cada conversa sem projeto ganha uma pasta própria aqui dentro.",
      control: () => {
        const path = h("code", { class: "setting-path" }, "…");
        const problem = problemLine();
        api("sem-pasta/onde").then(({ pasta }) => { path.textContent = ui.reveal(pasta); }, (error) => { path.textContent = error.message; });
        const open = action("Abrir a pasta", () => api("sem-pasta/abrir-base", {}).then(
          () => { problem.hidden = true; },
          (error) => { problem.textContent = error.message; problem.hidden = false; },
        ));
        return [h("div", { class: "setting-line" }, path, open), problem];
      },
      wide: true,
    },
    {
      section: "geral", title: "Ajuda e atalhos", words: "teclado comandos",
      control: () => action("Ver", () => {
        dialog.close();
        $("help-toggle").click();
      }),
    },
    {
      section: "geral", title: "Versão", words: "muse code sdk",
      control: () => {
        const { museVersion, sdkVersion } = ui.state.overview;
        return h("span", { class: "setting-value" }, `Muse Code ${museVersion ?? "?"}${museVersion === sdkVersion ? "" : ` · SDK ${sdkVersion ?? "?"}`}`);
      },
    },
    {
      section: "aparencia", title: "Tema", words: "claro escuro sistema windows cores",
      control: () => segmented("Tema", THEMES, ui.theme.get(), ui.theme.set),
    },
    {
      section: "aparencia", title: "Largura da conversa", words: "coluna estreita larga",
      control: () => segmented("Largura da conversa", WIDTHS, width(), (id) => {
        store.set("width", id);
        applyLook();
      }),
    },
    {
      section: "aparencia", title: "Tamanho do texto", words: "fonte letra zoom",
      hint: "Vale para as mensagens da conversa.",
      control: () => segmented("Tamanho do texto", SIZES, size(), (id) => {
        store.set("text-size", id);
        applyLook();
      }),
    },
    {
      section: "conversa", title: "Detalhe da conversa", words: "exibicao transcricao raciocinio ferramentas",
      hint: "Resumido mostra só as mensagens; Detalhado abre ações e raciocínio. Ctrl+O alterna.",
      control: () => segmented("Detalhe da conversa", ui.detail.levels, ui.detail.get(), ui.detail.set),
    },
    {
      section: "conversa", title: "Sugerir a próxima mensagem", words: "cinza tab sugestao",
      hint: "Aparece em cinza na caixa; Tab aceita. Cada sugestão gasta uns 22 mil tokens.",
      control: () => toggle("Sugerir a próxima mensagem", suggestionsOn, toggleSuggestions),
    },
    {
      section: "voz", title: "Microfone", words: "ditado falar audio",
      hint: "Para falar em vez de digitar, clique no microfone ou aperte Alt+V.",
      control: () => {
        const problem = problemLine();
        const button = h("button", { class: "button setting-mic", type: "button", "aria-haspopup": "menu" }, ui.mic.name());
        button.addEventListener("click", async () => {
          const why = await ui.mic.menu(button, () => { button.textContent = ui.mic.name(); });
          problem.textContent = why ?? "";
          problem.hidden = !why;
        });
        return [button, problem];
      },
    },
    {
      section: "notificacoes", title: "Avisar no Windows", words: "notificacoes avisos",
      hint: "Quando o Muse pedir aprovação, perguntar ou terminar e a janela estiver atrás.",
      control: () => {
        const problem = problemLine();
        return [toggle("Avisar no Windows", ui.notifications.on, ui.notifications.toggle, problem), problem];
      },
    },
    {
      section: "apagadas", title: "Lixeira", words: "apagar restaurar excluir conversas recuperar", wide: true,
      hint: "Ficam aqui até você apagar de vez.",
      control: () => ui.trash?.() ?? h("p", { class: "hint" }, "Indisponível."),
    },
    {
      section: "uso", title: "Limites de uso do plano", words: "consumo semanal tokens", wide: true,
      control: () => {
        const box = h("div", { class: "setting-usage" }, h("p", { class: "hint" }, "Lendo o uso…"));
        ui.usage().then((nodes) => box.replaceChildren(...nodes));
        return box;
      },
    },
  ];

  // ---------- a janela ----------

  function build(first) {
    let section = first;
    const search = h("input", { type: "text", class: "settings-search", placeholder: "Procurar", "aria-label": "Procurar nas configurações", autocomplete: "off", spellcheck: false });
    const title = h("h2", { id: "settings-title" });
    const body = h("div", { class: "settings-body" });
    const nav = h("nav", { "aria-label": "Seções" }, Object.entries(SECTIONS).map(([id, label]) => h("button", {
      type: "button", class: "settings-tab", "data-section": id,
      onclick: () => {
        section = id;
        search.value = "";
        draw();
      },
    }, label)));

    const row = (setting) => h("div", { class: setting.wide ? "setting wide-setting" : "setting" },
      h("div", { class: "setting-text" }, h("strong", {}, setting.title), setting.hint && h("small", {}, setting.hint)),
      setting.control());

    function draw() {
      const words = plain(search.value).split(/\s+/).filter(Boolean);
      for (const tab of nav.children) tab.setAttribute("aria-current", String(!words.length && tab.dataset.section === section));
      if (!words.length) {
        title.textContent = SECTIONS[section];
        return body.replaceChildren(...SETTINGS.filter((s) => s.section === section).map(row));
      }
      title.textContent = "Resultados";
      const found = SETTINGS.filter((s) => {
        const text = plain(`${SECTIONS[s.section]} ${s.title} ${s.hint ?? ""} ${s.words}`);
        return words.every((word) => text.includes(word));
      });
      body.replaceChildren(...(found.length
        ? found.flatMap((s, i) => [s.section !== found[i - 1]?.section && h("h3", {}, SECTIONS[s.section]), row(s)].filter(Boolean))
        : [h("p", { class: "hint" }, "Nada encontrado.")]));
    }

    search.addEventListener("input", draw);
    const node = h("dialog", { class: "settings", "aria-label": "Configurações" },
      h("div", { class: "settings-grid" },
        h("div", { class: "settings-side" }, search, nav),
        h("div", { class: "settings-main" },
          h("div", { class: "settings-head" }, title,
            h("button", { class: "icon-button", type: "button", title: "Fechar (Esc)", "aria-label": "Fechar as configurações", onclick: () => node.close() }, icon("x"))),
          body)));
    node.show_ = (next) => {
      section = next;
      search.value = "";
      draw();
    };
    draw();
    return node;
  }

  function open(section = "geral") {
    if (dialog?.open) return dialog.show_(section);
    if (document.querySelector("dialog[open]")) return;
    ui.closeMenu();
    const node = build(Object.hasOwn(SECTIONS, section) ? section : "geral");
    dialog = node;
    const note = ui.pendingNote();
    if (note) node.prepend(note);
    node.addEventListener("keydown", (event) => {
      if (event.key !== "," || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      node.close();
    });
    node.addEventListener("click", (event) => event.target === node && node.close()); // clique no fundo
    node.addEventListener("close", () => {
      ui.closeMenu();
      node.remove();
      if (dialog === node) dialog = null;
    });
    document.body.append(node);
    node.showModal();
    node.querySelector(".settings-search").focus();
  }

  ui.openSettings = open;
  registry.settings = open; // o app.js põe a entrada nos menus do rodapé e do título
  ui.addShortcut({ ctrl: true, key: ",", run: () => open(), label: "Configurações" });
  ui.addCommand({ name: "configuracoes", hint: "Aparência, conversa, voz, avisos e uso", run: () => open() });
}
