// Mudar o próprio programa: o cartão que instala o que o Muse preparou na oficina, a janela com as
// mudanças e o "/versao" para voltar. O servidor está em recursos/atualizacao.mjs.
export default function (ui) {
  const { h, api, reveal, state } = ui;
  const box = h("div", { id: "musa-instalacao", "aria-live": "polite" });
  ui.$("pending").before(box);

  let proposal = null;
  let closed = null; // cartão respondido que a pessoa fechou
  let seq = 0;

  const sessionId = () => state.current?.sessionId ?? null;

  async function refresh() {
    const mine = ++seq;
    const found = await api("atualizacao/estado").catch(() => null);
    if (mine !== seq || !found) return; // reiniciando: o cartão fica como está
    proposal = found.proposta;
    draw();
  }

  function dialog(title, ...content) {
    const node = h("dialog", { class: "musa-dialog musa-versao", "aria-label": title },
      h("h2", {}, title),
      ...content,
      h("form", { method: "dialog", class: "picker-actions" }, h("button", { class: "button", type: "submit" }, "Fechar")));
    node.addEventListener("close", () => node.remove());
    document.body.append(node);
    node.showModal();
    return node;
  }

  // ---------- as mudanças ----------

  const lineClass = (line) => (line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : "");

  const showChanges = (current) => ui.attempt(async () => {
    const { arquivos } = await api(`atualizacao/mudancas?id=${encodeURIComponent(current.id)}`);
    const small = arquivos.reduce((total, file) => total + file.diff.length, 0) < 40_000;
    dialog("O que muda no programa", h("div", { class: "musa-changes" }, arquivos.map((file) => h("details", { open: small },
      h("summary", {}, h("code", {}, reveal(file.caminho)), ` (${file.tipo})`),
      h("pre", { class: "diff" }, file.diff.split("\n").map((line) => h("span", { class: lineClass(line) }, reveal(line) || " ")))))));
  });

  // ---------- o cartão ----------

  const answer = (current, aceitar) => ui.attempt(async () => {
    if (aceitar) {
      current.estado = "testando";
      draw();
    }
    try {
      await api("atualizacao/responder", { id: current.id, aceitar });
    } finally {
      await refresh();
    }
  });

  const TITLES = { instalado: "Mudança instalada", recusado: "Mudança recusada", falhou: "Nada foi instalado" };

  function card(current) {
    const done = current.estado === "recusado" ? "Você recusou. Nada foi instalado." : current.mensagem;
    return h("section", { class: `card approval musa-card musa-install ${current.estado}` },
      h("h2", {}, TITLES[current.estado] ?? "Instalar a mudança no programa?"),
      h("p", { class: "musa-label" }, "O que o Muse diz que fez"),
      h("pre", {}, reveal(current.resumo)),
      h("p", { class: "musa-label" }, `Arquivos que mudam (${current.arquivos.length})`),
      h("ul", { class: "musa-files" }, current.arquivos.map((file) => h("li", {},
        h("code", {}, reveal(file.caminho)),
        h("span", { class: "hint" }, ` ${file.tipo}, +${file.mais} −${file.menos}`)))),
      h("div", { class: "choices" }, h("button", { class: "button musa-see", type: "button", onclick: () => showChanges(current) }, "Ver as mudanças")),
      current.estado === "esperando" && current.avisos.map((text) => h("p", { class: "hint" }, reveal(text))),
      current.estado === "esperando" && h("div", { class: "choices" },
        h("button", { class: "button primary musa-do", type: "button", onclick: () => answer(current, true) }, "Instalar"),
        h("button", { class: "button musa-no", type: "button", onclick: () => answer(current, false) }, "Recusar")),
      current.estado === "testando" && h("p", { class: "hint" }, "Testando a versão nova antes de trocar. Leva alguns segundos…"),
      done && h("p", { class: current.estado === "falhou" ? "fail" : "musa-done" }, reveal(done)),
      done && h("button", {
        class: "link", type: "button",
        onclick: () => {
          closed = current.id;
          draw();
        },
      }, "Fechar"));
  }

  function draw() {
    const mine = proposal && proposal.id !== closed && proposal.sessionId === sessionId();
    box.replaceChildren(...(mine ? [card(proposal)] : []));
  }

  // ---------- /versao ----------

  async function openVersions() {
    const status = await ui.attempt(() => api("atualizacao/estado"));
    if (!status) return;
    const last = status.versoes.find((version) => !version.desfeita);
    const when = (version) => new Date(version.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    let sheet;
    let armed = false;
    const back = last && h("button", {
      class: "button musa-back", type: "button",
      onclick: () => {
        // Dois cliques: voltar desfaz o que está valendo.
        if (!armed) {
          armed = true;
          back.textContent = `Confirmar: voltar à versão de antes de ${when(last)}`;
          return;
        }
        sheet.close();
        ui.attempt(async () => ui.banner((await api("atualizacao/voltar", {})).mensagem));
      },
    }, "Voltar à versão anterior");
    const workshop = status.oficina && status.origem && h("button", {
      class: "button musa-look", type: "button",
      onclick: () => {
        sheet.close();
        ui.attempt(async () => {
          closed = null;
          await api("atualizacao/propor", { sessionId: sessionId(), resumo: "Pedido por você, pela tela. O Muse não resumiu." });
          await refresh();
        });
      },
    }, "Ver o que está na oficina");
    sheet = dialog("Mudanças no programa",
      h("p", {}, "Para mudar algo na Musa, peça ao Muse numa conversa. Nada é instalado sem o seu clique."),
      status.versoes.length
        ? h("ul", { class: "musa-files" }, status.versoes.map((version) => h("li", {},
          h("strong", {}, when(version)), ` ${reveal(version.resumo)} `,
          h("span", { class: "hint" }, `(${version.arquivos} arquivo(s)${version.desfeita ? ", desfeita" : ""})`))))
        : h("p", { class: "hint" }, "Nenhuma mudança foi instalada por aqui ainda."),
      (back || workshop) && h("div", { class: "choices" }, back, workshop));
  }

  ui.addCommand({ name: "versao", hint: "Mudanças no programa e voltar à versão anterior", run: openVersions });

  ui.on("atualizacao:mudou", () => refresh());
  ui.on("atualizacao:abrir", (message) => {
    // Só segue para a oficina quem está na conversa onde o cartão foi aceito.
    if (!state.opening && sessionId() === message.de) ui.openSession(message.sessionId);
  });
  ui.onChange(() => {
    draw();
    refresh();
  });
  window.addEventListener("focus", () => refresh());
}
