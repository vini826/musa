// Apagar conversa (com confirmação) e a lista das apagadas, que as Configurações mostram.
export default function (ui) {
  const { h, api, attempt, state, ago, folderName } = ui;

  const where = (folder) => ((state.overview.noFolders ?? []).some((p) => ui.samePath(p, folder)) ? "Nenhuma pasta" : folderName(folder));

  function confirm({ title, lines, yes, run }) {
    if (document.querySelector("dialog.confirm-delete")) return;
    ui.closeMenu();
    const dialog = h("dialog", { class: "confirm-delete", "aria-label": title },
      h("h2", {}, title),
      lines.map((line) => h("p", {}, line)),
      h("form", { method: "dialog", class: "picker-actions" },
        h("button", { class: "button", type: "submit", value: "", autofocus: true }, "Cancelar"),
        h("button", { class: "button destroy", type: "submit", value: "ok" }, yes)));
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (dialog.returnValue === "ok") run();
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  function discard(sessionId) {
    const session = state.overview.sessions.find((s) => s.sessionId === sessionId);
    const title = session?.title ?? "Conversa sem título";
    confirm({
      title: "Apagar esta conversa?",
      lines: [`“${title}” sai da lista e vai para Configurações, Conversas apagadas, de onde dá para restaurar.`,
        "Os arquivos que o Muse criou ou alterou continuam onde estão."],
      yes: "Apagar",
      run: () => attempt(async () => {
        await api("lixeira/apagar", { sessionId });
        if (state.current?.sessionId === sessionId) ui.newConversation();
        await ui.refresh();
      }),
    });
  }

  ui.addSessionMenuItem(() => "-");
  ui.addSessionMenuItem((session) => ({ label: "Apagar", danger: true, run: () => discard(session.sessionId) }));
  ui.addTitleMenuItem((sessionId) => ({ label: "Apagar conversa", danger: true, run: () => discard(sessionId) }));

  /** O conteúdo da seção "Conversas apagadas". */
  ui.trash = () => {
    const box = h("div", { class: "trash" });
    const problem = h("p", { class: "setting-problem", role: "alert", hidden: true });
    const call = async (route, body) => {
      problem.hidden = true;
      try {
        await api(route, body);
        await ui.refresh();
      } catch (error) {
        problem.textContent = error.message;
        problem.hidden = false;
      }
      await draw();
    };
    const forever = (title, lines, body) => confirm({ title, lines, yes: "Apagar de vez", run: () => call("lixeira/apagar-de-vez", body) });

    async function draw() {
      const { conversas } = await api("lixeira");
      if (!conversas.length) return box.replaceChildren(h("p", { class: "hint" }, "Nada aqui."), problem);
      // replaceChildren é do navegador: um `false` solto apareceria escrito na tela.
      box.replaceChildren(...[
        h("ul", { class: "trash-list" }, conversas.map((c) => h("li", {},
          h("div", { class: "trash-text" }, h("strong", {}, c.title),
            h("small", {}, [c.folder && where(c.folder), `apagada ${ago(c.deletedAt)}`].filter(Boolean).join(" · "))),
          h("button", { class: "button", type: "button", onclick: () => call("lixeira/restaurar", { sessionId: c.sessionId }) }, "Restaurar"),
          h("button", {
            class: "button destroy", type: "button",
            onclick: () => forever("Apagar de vez?", [`“${c.title}” não poderá ser recuperada.`], { sessionId: c.sessionId }),
          }, "Apagar de vez")))),
        conversas.length > 1 && h("button", {
          class: "button destroy", type: "button",
          onclick: () => forever("Esvaziar a lixeira?", [`As ${conversas.length} conversas apagadas não poderão ser recuperadas.`], { all: true }),
        }, "Esvaziar"),
        problem].filter(Boolean));
    }
    draw().catch((error) => box.replaceChildren(h("p", { class: "setting-problem", role: "alert" }, error.message)));
    return box;
  };
}
