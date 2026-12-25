// Página "Conectores e plugins": conectores (MCP), plugins e habilidades do Muse.
export default function (ui) {
  const { h, icon, api, reveal, state } = ui;
  const PAGE = "conectores";
  const TABS = [["conectores", "Conectores"], ["plugins", "Plugins"], ["habilidades", "Habilidades"]];
  const ACTIVATION = [["on", "Ligada"], ["user-invocable-only", "Só quando eu chamar com /"], ["off", "Desligada"]];
  const GROUPS = [["user", "Suas"], ["project", "Deste projeto"], ["plugin", "De plugins"], ["bundled", "Que vêm com o Muse"]];
  const NEXT_TIME = "Mudanças valem a partir da sua próxima mensagem.";

  let tab = "conectores";
  let view = null; // { root, list, tabs } enquanto a página está aberta
  let seq = 0;
  let filter = "";

  ui.addIcon("plug", "M7.5 2.5v4M12.5 2.5v4M5 6.5h10V9a5 5 0 0 1-10 0zM10 14v3.500");

  const where = () => {
    const found = ui.where();
    return found ? `?${found}` : "";
  };
  const button = (label, onclick, extra = "", props = {}) =>
    h("button", { class: `button ${extra}`.trim(), type: "button", onclick, ...props }, label);
  const badge = (text, kind = "") => h("span", { class: `cx-badge ${kind}`.trim() }, text);
  const hint = (...children) => h("p", { class: "hint" }, ...children);
  const code = (text) => h("code", { class: "cx-code" }, reveal(text));
  const empty = (text) => h("p", { class: "cx-empty" }, text);
  const count = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : null);

  /** Faz uma ação com o botão travado e recarrega a aba. O erro aparece no aviso do topo. */
  async function act(control, work) {
    control.disabled = true;
    ui.banner();
    await ui.attempt(work);
    control.disabled = false;
    await load();
  }

  function toggle(on, label, change) {
    const input = h("input", { type: "checkbox", role: "switch", checked: on, "aria-label": label });
    input.addEventListener("change", () => act(input, () => change(input.checked)));
    return h("label", { class: "cx-switch", title: on ? "Ligado" : "Desligado" }, input, h("span"));
  }

  // ---------- janelas ----------

  function openDialog(title) {
    const body = h("div", { class: "cx-body" });
    const error = h("p", { class: "cx-error", role: "alert", hidden: true });
    const actions = h("div", { class: "picker-actions" });
    const box = h("dialog", { class: "cx-dialog", "aria-label": title }, h("h2", {}, title), body, error, actions);
    box.addEventListener("close", () => box.remove());
    document.body.append(box);
    box.showModal();
    return {
      box,
      fill(content, buttons) {
        error.hidden = true;
        body.replaceChildren(...content.filter(Boolean));
        actions.replaceChildren(...buttons.filter(Boolean));
      },
      async run(control, work) {
        control.disabled = true;
        error.hidden = true;
        try {
          await work();
        } catch (failure) {
          error.textContent = failure.message;
          error.hidden = false;
        }
        control.disabled = false;
      },
      close: () => box.close(),
    };
  }

  /** Pergunta antes de fazer algo que roda programa ou apaga. Devolve true se a pessoa confirmar. */
  function ask({ title, text, items = [], ok, after }) {
    return new Promise((resolve) => {
      const dialog = openDialog(title);
      let answer = false;
      dialog.box.addEventListener("close", () => resolve(answer));
      dialog.fill(
        [h("p", {}, text), ...items.map(code), after && hint(after)],
        [button("Cancelar", dialog.close), button(ok, () => {
          answer = true;
          dialog.close();
        }, "primary")],
      );
    });
  }

  const field = (label, control, help) => h("label", { class: "cx-field" }, h("span", {}, label), control, help && h("small", {}, help));
  const textInput = (props = {}) => h("input", { type: "text", autocomplete: "off", spellcheck: false, ...props });
  const secretInput = (props = {}) => h("input", { type: "password", autocomplete: "new-password", ...props });

  /** Linhas "nome + valor escondido", para variáveis e cabeçalhos. */
  function pairs(title, addLabel, nameHint) {
    const rows = h("div", { class: "cx-pairs" });
    const add = () => {
      const row = h("div", { class: "cx-pair" },
        textInput({ placeholder: nameHint, "aria-label": `${title}: nome` }),
        secretInput({ placeholder: "Valor", "aria-label": `${title}: valor` }),
        h("button", { class: "icon-button", type: "button", "aria-label": "Tirar esta linha", onclick: () => row.remove() }, icon("x")));
      rows.append(row);
      row.firstChild.focus();
    };
    return {
      node: h("div", { class: "cx-field" }, h("span", {}, title), rows, h("button", { class: "link cx-add", type: "button", onclick: add }, addLabel)),
      value: () => [...rows.children].map((row) => ({ nome: row.children[0].value.trim(), valor: row.children[1].value })),
    };
  }

  function choice(name, options, onchange) {
    return h("div", { class: "cx-choice", role: "radiogroup" }, options.map(([value, label], i) =>
      h("label", {}, h("input", { type: "radio", name, value, checked: i === 0, onchange: () => onchange(value) }), h("span", {}, label))));
  }

  // ---------- conectores ----------

  function addConnector() {
    const dialog = openDialog("Adicionar conector");
    let kind = "programa";
    const name = textInput({ placeholder: "por exemplo: arquivos", required: true });
    const commandLine = textInput({ placeholder: "npx -y nome-do-pacote", class: "cx-mono" });
    const address = textInput({ placeholder: "https://exemplo.com/mcp", class: "cx-mono" });
    const token = secretInput();
    const variables = pairs("Variáveis e chaves (se pedir)", "+ Adicionar variável", "NOME_DA_CHAVE");
    const headers = pairs("Cabeçalhos extras (se pedir)", "+ Adicionar cabeçalho", "X-Api-Key");

    const program = h("div", { class: "cx-body" },
      field("Comando que liga o conector", commandLine, "Copie das instruções do conector. Use aspas em caminhos com espaço."),
      variables.node);
    const remote = h("div", { class: "cx-body", hidden: true },
      field("Endereço", address),
      field("Chave de acesso (opcional)", token, "Se o serviço usa login no navegador, deixe vazio e clique em Entrar depois."),
      headers.node);

    const data = () => ({
      nome: name.value.trim(), tipo: kind,
      ...(kind === "programa" ? { comando: commandLine.value, variaveis: variables.value() }
        : { endereco: address.value.trim(), chave: token.value, cabecalhos: headers.value() }),
    });

    const next = button("Continuar", () => dialog.run(next, async () => {
      const sent = data();
      const { resumo } = await api("conectores/mcp/adicionar", sent);
      confirmStep(sent, resumo);
    }), "primary");

    const formStep = () => dialog.fill(
      [
        field("Nome", name, "Letras sem acento, números, hífen ou sublinhado."),
        choice("cx-kind", [["programa", "Programa neste computador"], ["endereco", "Endereço na internet"]], (value) => {
          kind = value;
          program.hidden = kind !== "programa";
          remote.hidden = kind !== "endereco";
        }),
        program, remote,
      ],
      [button("Cancelar", dialog.close), next],
    );
    // Voltar precisa mostrar a opção que estava marcada.
    const back = () => {
      formStep();
      dialog.box.querySelector(`input[name="cx-kind"][value="${kind}"]`).checked = true;
    };

    function confirmStep(sent, summary) {
      const local = summary.kind === "programa";
      const confirm = button("Adicionar", () => dialog.run(confirm, async () => {
        await api("conectores/mcp/adicionar", { ...sent, confirmar: true });
        dialog.close();
        await load();
      }), "primary");
      dialog.fill(
        [
          h("p", { class: "cx-warn" }, local
            ? "Isto faz um programa rodar no seu computador, com as suas permissões, nas próximas conversas. Ele pode ler e mudar arquivos e usar a internet."
            : "O Muse vai se ligar a este endereço nas próximas conversas e pode enviar a ele informações da conversa."),
          h("p", {}, "Só adicione se você confia em quem fez."),
          local ? h("ol", { class: "cx-parts", "aria-label": "Comando, parte por parte" }, summary.parts.map((part) => h("li", {}, code(part))))
            : code(summary.address),
          summary.secrets.length ? hint(`Com os segredos: ${summary.secrets.join(", ")} (guardados no arquivo de configuração do Muse).`) : null,
        ],
        [button("Voltar", back), confirm],
      );
    }

    formStep();
    name.focus();
  }

  function loginArea(server) {
    if (server.project || server.auth === "none") return null;
    const post = (route) => (event) => act(event.currentTarget, () => api(`conectores/mcp/${route}`, { nome: server.name }));
    const { login } = server;
    if (login?.state === "esperando") {
      return h("div", { class: "cx-login" },
        h("span", {}, "Esperando você entrar no navegador…"),
        login.url && h("a", { href: login.url, target: "_blank", rel: "noreferrer noopener" }, "Abrir a página de entrada"),
        button("Cancelar", post("cancelar-entrada")));
    }
    const out = server.auth === "logged-out";
    return h("div", { class: "cx-login" },
      h("span", { class: "hint" }, out ? "Se o serviço pedir login, entre pelo navegador." : "Você já entrou neste serviço."),
      out ? button("Entrar", post("entrar")) : button("Sair", post("sair")),
      login?.state === "erro" && h("p", { class: "cx-error" }, login.message));
  }

  function connectorCard(server) {
    const remove = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({
        title: `Remover ${server.name}?`, ok: "Remover",
        text: "O conector sai da configuração do Muse, junto com as chaves guardadas nele.",
      }))) return;
      await act(control, () => api("conectores/mcp/remover", { nome: server.name, confirmar: true }));
    };
    return h("article", { class: server.enabled ? "cx-card" : "cx-card off", "data-name": server.name },
      h("div", { class: "cx-head" },
        h("strong", {}, server.name),
        badge(server.kind === "programa" ? "Programa" : "Internet"),
        badge(server.enabled ? "Ligado" : "Desligado", server.enabled ? "good" : ""),
        server.project && badge("Do projeto"),
        h("span", { class: "cx-space" }),
        !server.project && button("Remover", remove),
        !server.project && toggle(server.enabled, `Ligar ${server.name}`, (ligado) => api("conectores/mcp/ligar", { nome: server.name, ligado }))),
      code(server.address ?? server.command ?? ""),
      server.secrets.length ? hint(`Segredos guardados: ${server.secrets.join(", ")} (os valores não aparecem aqui).`) : null,
      server.project ? hint("Vem do arquivo .mcp.json da pasta do projeto. Para mudar, edite esse arquivo.") : null,
      loginArea(server));
  }

  async function connectorsTab() {
    const { conectores, projetoIgnorado } = await api(`conectores/mcp${where()}`);
    return [
      hint("Conectores ligam o Muse a outros serviços e programas (padrão MCP). ", NEXT_TIME,
        " Aqui aparece a configuração; se um conector falhar, o Muse avisa na conversa."),
      h("div", { class: "cx-bar" }, button("Adicionar conector", addConnector, "primary")),
      projetoIgnorado && h("p", { class: "cx-warn" }, "Esta pasta tem um arquivo .mcp.json com conectores, mas o Muse só o usa em pasta confiável. ",
        "Para confiar, abra o terminal nessa pasta, rode muse e aceite a pergunta de confiança."),
      ...(conectores.length ? conectores.map(connectorCard) : [empty("Nenhum conector ainda.")]),
    ];
  }

  // ---------- instalar de uma pasta ----------

  /** Escolhe entre o que existe dentro dos projetos da lista. Nunca uma pasta qualquer do computador. */
  function folderPicker(kind, labels) {
    const projects = state.overview.projects.filter((p) => p.exists);
    const current = ui.folder();
    const select = h("select", { class: "cx-select" }, projects.map((p) =>
      h("option", { value: p.path, selected: ui.samePath(p.path, current) }, p.name)));
    const list = h("div", { class: "cx-found" });
    let found = [];
    let asked = 0;
    async function refresh() {
      const turn = ++asked;
      found = [];
      list.replaceChildren(hint("Procurando…"));
      if (!select.value) return list.replaceChildren(hint("Adicione uma pasta na barra lateral primeiro."));
      const { itens } = await api(`conectores/pastas?project=${encodeURIComponent(select.value)}`).catch(() => ({ itens: [] }));
      if (turn !== asked) return undefined;
      found = itens.filter((i) => i.kind === kind);
      return list.replaceChildren(...(found.length ? found.map((item, i) =>
        h("label", { class: "cx-option" },
          h("input", { type: "radio", name: "cx-folder", value: String(i), checked: i === 0 }),
          h("span", {}, reveal(item.folder || "(a própria pasta do projeto)")))) : [hint(labels.none)]));
    }
    select.addEventListener("change", refresh);
    refresh();
    return {
      nodes: [field("Projeto", select), h("div", { class: "cx-field" }, h("span", {}, labels.pick), list)],
      chosen() {
        const at = list.querySelector("input:checked");
        if (!at) throw new Error(labels.none);
        return { query: `?project=${encodeURIComponent(select.value)}`, pasta: found[Number(at.value)].folder };
      },
    };
  }

  function installFromFolder({ title, kind, route, warning, pick, none }) {
    const dialog = openDialog(title);
    const picker = folderPicker(kind, { pick, none });
    const ok = button("Instalar", () => dialog.run(ok, async () => {
      const { query, pasta } = picker.chosen();
      await api(`conectores/${route}${query}`, { pasta, confirmar: true });
      dialog.close();
      await load();
    }), "primary");
    dialog.fill([h("p", { class: "cx-warn" }, warning), ...picker.nodes], [button("Cancelar", dialog.close), ok]);
  }

  // ---------- plugins ----------

  function addStore() {
    const dialog = openDialog("Adicionar loja de plugins");
    let from = "internet";
    const name = textInput({ placeholder: "um nome curto para a loja" });
    const source = textInput({ placeholder: "dono/repositorio ou https://…", class: "cx-mono" });
    const picker = folderPicker("loja", { pick: "Loja encontrada", none: "Não achei nenhuma loja de plugins nesse projeto." });
    const internet = h("div", { class: "cx-body" }, field("Endereço da loja", source, "Do GitHub (dono/repositorio) ou um endereço https:// de repositório Git."));
    const local = h("div", { class: "cx-body", hidden: true }, picker.nodes);
    const ok = button("Adicionar", () => dialog.run(ok, async () => {
      let query = "";
      const body = { nome: name.value.trim(), confirmar: true };
      if (from === "internet") body.origem = source.value.trim();
      else ({ query, pasta: body.pasta } = picker.chosen());
      await api(`conectores/lojas/adicionar${query}`, body);
      dialog.close();
      await load();
    }), "primary");
    dialog.fill(
      [
        hint("Uma loja é uma lista de plugins. Adicionar só baixa a lista; nada é instalado ainda."),
        field("Nome", name),
        choice("cx-from", [["internet", "Da internet"], ["pasta", "De uma pasta de projeto"]], (value) => {
          from = value;
          internet.hidden = from !== "internet";
          local.hidden = from !== "pasta";
        }),
        internet, local,
      ],
      [button("Cancelar", dialog.close), ok],
    );
    name.focus();
  }

  const PLUGIN_WARNING = "Um plugin traz instruções que o Muse passa a seguir e pode trazer programas. Só instale se você confia em quem fez. Programas e conectores dele só rodam depois que você autorizar.";
  const STATUS = { trusted_enabled: ["Autorizado", "good"], trusted_disabled: ["Recusado", ""] };

  function pluginRuns(plugin) {
    if (!plugin.runs.length) return null;
    const waiting = plugin.runs.filter((r) => !STATUS[r.status]);
    const authorize = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({
        title: `Autorizar ${plugin.name}?`, ok: "Autorizar",
        text: "Estes comandos e conectores vão rodar no seu computador, com as suas permissões. Leia antes:",
        items: plugin.runs.map((r) => `${r.kind}: ${r.what}`),
      }))) return;
      await act(control, () => api("conectores/plugins/autorizar", { id: plugin.id, vistos: plugin.runs.map((r) => r.hash), confirmar: true }));
    };
    return h("div", { class: waiting.length ? "cx-runs waiting" : "cx-runs" },
      h("p", { class: "cx-runs-title" }, waiting.length ? "Precisa da sua autorização para rodar:" : "Roda no seu computador:"),
      h("ul", {}, plugin.runs.map((r) => h("li", {}, badge(r.kind), code(r.what), badge(...(STATUS[r.status] ?? ["Aguardando", "warn"]))))),
      h("div", { class: "cx-bar" },
        plugin.runs.some((r) => r.status !== "trusted_enabled") && button("Autorizar", authorize, "primary"),
        plugin.runs.some((r) => r.status !== "trusted_disabled") && button("Não autorizar", (event) =>
          act(event.currentTarget, () => api("conectores/plugins/recusar", { id: plugin.id })))));
  }

  function pluginCard(plugin) {
    const remove = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({ title: `Remover ${plugin.name}?`, ok: "Remover", text: "O plugin e as habilidades dele saem do Muse." }))) return;
      await act(control, () => api("conectores/plugins/remover", { id: plugin.id, confirmar: true }));
    };
    const update = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({ title: `Atualizar ${plugin.name}?`, ok: "Atualizar", text: "Baixa de novo da origem. Só atualize se ainda confia em quem fez." }))) return;
      await act(control, () => api("conectores/plugins/atualizar", { id: plugin.id, confirmar: true }));
    };
    const { counts } = plugin;
    const contents = [
      count(counts.skills, "habilidade", "habilidades"), count(counts.commands, "comando", "comandos"),
      count(counts.connectors, "conector", "conectores"), count(counts.hooks, "ação automática", "ações automáticas"),
    ].filter(Boolean).join(" · ");
    return h("article", { class: plugin.enabled ? "cx-card" : "cx-card off", "data-name": plugin.id },
      h("div", { class: "cx-head" },
        h("strong", {}, plugin.name),
        plugin.version && badge(`v${plugin.version}`),
        badge(plugin.enabled ? "Ligado" : "Desligado", plugin.enabled ? "good" : ""),
        plugin.broken && badge("Com problema", "warn"),
        h("span", { class: "cx-space" }),
        button("Atualizar", update),
        button("Remover", remove),
        toggle(plugin.enabled, `Ligar ${plugin.name}`, (ligado) => api("conectores/plugins/ligar", { id: plugin.id, ligado }))),
      plugin.description && h("p", { class: "cx-desc" }, plugin.description),
      contents && hint(contents),
      plugin.warning && hint(plugin.warning),
      pluginRuns(plugin));
  }

  function storeRow(store) {
    const post = (route, extra) => (event) => act(event.currentTarget, () => api(`conectores/lojas/${route}`, { nome: store.name, ...extra }));
    const remove = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({ title: `Remover a loja ${store.name}?`, ok: "Remover", text: "Os plugins já instalados continuam." }))) return;
      await act(control, () => api("conectores/lojas/remover", { nome: store.name, confirmar: true }));
    };
    return h("article", { class: "cx-card" },
      h("div", { class: "cx-head" },
        h("strong", {}, store.name),
        badge(count(store.count, "plugin", "plugins") ?? "vazia"),
        h("span", { class: "cx-space" }),
        button("Atualizar lista", post("atualizar")),
        button("Remover", remove)),
      code(store.source));
  }

  function availableRow(entry) {
    const install = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({ title: `Instalar ${entry.name}?`, ok: "Instalar", text: PLUGIN_WARNING }))) return;
      await act(control, () => api("conectores/plugins/instalar", { nome: entry.name, loja: entry.marketplace, confirmar: true }));
    };
    return h("article", { class: "cx-card" },
      h("div", { class: "cx-head" },
        h("strong", {}, entry.name),
        entry.version && badge(`v${entry.version}`),
        badge(entry.marketplace),
        h("span", { class: "cx-space" }),
        entry.installed ? badge("Instalado", "good") : button("Instalar", install)),
      entry.description && h("p", { class: "cx-desc" }, entry.description));
  }

  async function pluginsTab() {
    const { plugins, disponiveis, lojas } = await api("conectores/plugins");
    return [
      hint("Plugins são pacotes com habilidades, comandos e conectores prontos. ", NEXT_TIME),
      h("div", { class: "cx-bar" },
        button("Adicionar loja", addStore, "primary"),
        button("Instalar de uma pasta", () => installFromFolder({
          title: "Instalar plugin de uma pasta", kind: "plugin", route: "plugins/instalar", warning: PLUGIN_WARNING,
          pick: "Plugin encontrado", none: "Não achei nenhum plugin nesse projeto. Coloque a pasta do plugin dentro de um projeto da sua lista.",
        }))),
      h("h3", {}, "Instalados"),
      ...(plugins.length ? plugins.map(pluginCard) : [empty("Nenhum plugin instalado.")]),
      h("h3", {}, "Disponíveis nas lojas"),
      ...(disponiveis.length ? disponiveis.map(availableRow) : [empty(lojas.length ? "As lojas não têm plugins agora." : "Adicione uma loja para ver plugins aqui.")]),
      lojas.length ? h("h3", {}, "Lojas") : null,
      ...lojas.map(storeRow),
    ];
  }

  // ---------- habilidades ----------

  function skillRow(skill) {
    const select = h("select", { class: "cx-select", "aria-label": `Como usar ${skill.name}` },
      ACTIVATION.map(([value, label]) => h("option", { value, selected: value === skill.activation }, label)));
    select.addEventListener("change", () => act(select, () =>
      api(`conectores/habilidades/ativar${where()}`, { id: skill.id, scope: skill.scope, modo: select.value })));
    const remove = async (event) => {
      const control = event.currentTarget;
      if (!(await ask({ title: `Remover ${skill.name}?`, ok: "Remover", text: "Os arquivos instalados desta habilidade são apagados do Muse." }))) return;
      await act(control, () => api("conectores/habilidades/remover", { id: skill.id, confirmar: true }));
    };
    // "plugin:nome:habilidade" vira a habilidade com o nome do plugin ao lado.
    const [, plugin, name = skill.name] = /^plugin:([^:]+):(.+)$/.exec(skill.name) ?? [];
    return h("li", { class: skill.activation === "off" ? "cx-skill off" : "cx-skill", "data-name": skill.id },
      h("div", { class: "cx-skill-text" },
        h("p", {}, h("strong", {}, name), plugin && badge(plugin), skill.fromClaude && badge("do Claude Code")),
        h("p", { class: "cx-desc clamp", title: skill.description }, skill.description)),
      skill.removable && button("Remover", remove),
      select);
  }

  async function skillsTab() {
    const { habilidades } = await api(`conectores/habilidades${where()}`);
    const list = h("div", { class: "cx-groups" });
    const draw = () => {
      const wanted = filter.trim().toLowerCase();
      const shown = habilidades.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(wanted));
      list.replaceChildren(...GROUPS.flatMap(([scope, title]) => {
        const mine = shown.filter((s) => s.scope === scope);
        return mine.length ? [h("h3", {}, `${title} (${mine.length})`), h("ul", { class: "cx-skills" }, mine.map(skillRow))] : [];
      }));
      if (!shown.length) list.replaceChildren(empty("Nenhuma habilidade encontrada."));
    };
    const search = textInput({ placeholder: "Procurar habilidade", "aria-label": "Procurar habilidade", value: filter, class: "cx-search" });
    search.addEventListener("input", () => {
      filter = search.value;
      draw();
    });
    draw();
    return [
      hint("Habilidades são instruções prontas que o Muse usa sozinho ou quando você chama com /. ", NEXT_TIME),
      h("div", { class: "cx-bar" }, search,
        button("Instalar de uma pasta", () => installFromFolder({
          title: "Instalar habilidade de uma pasta", kind: "habilidade", route: "habilidades/instalar",
          warning: "O Muse passa a seguir as instruções desta habilidade. Só instale se você confia em quem escreveu.",
          pick: "Habilidade encontrada", none: "Não achei nenhuma habilidade (arquivo SKILL.md) nesse projeto.",
        }))),
      list,
    ];
  }

  // ---------- página ----------

  const LOADERS = { conectores: connectorsTab, plugins: pluginsTab, habilidades: skillsTab };

  async function load() {
    if (!view) return;
    const turn = ++seq;
    let content;
    try {
      content = await LOADERS[tab]();
    } catch (error) {
      content = [h("p", { class: "cx-error" }, error.message), h("div", { class: "cx-bar" }, button("Tentar de novo", () => load()))];
    }
    if (turn !== seq || !view) return;
    const scroll = view.root.parentElement.scrollTop;
    view.list.replaceChildren(...content.filter(Boolean));
    view.root.parentElement.scrollTop = scroll;
  }

  function showTab(next) {
    tab = next;
    if (!view) return;
    for (const node of view.tabs.children) {
      node.setAttribute("aria-selected", String(node.dataset.tab === tab));
    }
    view.list.replaceChildren(hint("Carregando…"));
    load();
  }

  ui.addPage({
    id: PAGE,
    label: "Conectores e plugins",
    icon: "plug",
    render(container) {
      const tabs = h("div", { class: "cx-tabs", role: "tablist" }, TABS.map(([id, label]) =>
        h("button", { type: "button", role: "tab", "data-tab": id, onclick: () => showTab(id) }, label)));
      const list = h("div", { class: "cx-list" });
      const root = h("div", { class: "cx" }, tabs, list);
      container.append(root);
      view = { root, list, tabs };
      showTab(tab);
      return () => {
        view = null;
        seq += 1;
        for (const box of document.querySelectorAll(".cx-dialog")) box.close();
      };
    },
  });

  const open = (next) => () => {
    tab = next;
    ui.openPage(PAGE);
  };

  ui.addPlusItem({ label: "Conectores", hint: "Ligar o Muse a outros serviços", run: open("conectores") });
  ui.addPlusItem({ label: "Plugins e habilidades", run: open("plugins") });
  ui.addCommand({ name: "conectores", hint: "Ligar o Muse a outros serviços", run: open("conectores") });
  ui.addCommand({ name: "plugins", hint: "Instalar e desligar plugins", run: open("plugins") });
  ui.addCommand({ name: "habilidades", hint: "Ver e desligar habilidades", run: open("habilidades") });
  ui.on("conectores:entrada", () => {
    if (tab === "conectores") load();
  });
}
