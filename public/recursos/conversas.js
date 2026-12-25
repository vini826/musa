// Aprovar o plano (e a aba "Plano"), ramificar, conversa paralela (Ctrl+;) e cópias separadas do projeto (worktrees).
import { markdown } from "../markdown.js";

// Na conversa paralela só há ferramentas de leitura.
const TOOL_NAMES = {
  read_file: "Leu o arquivo", search: "Procurou no projeto", list_dir: "Listou a pasta", glob: "Procurou arquivos",
  grep: "Procurou no texto", web_search: "Pesquisou na internet", web_fetch: "Abriu uma página", read_skill: "Leu a habilidade",
};

export default async function (ui) {
  const { $, h, icon, api, state, menu, banner, reveal, folderName, samePath } = ui;

  ui.addIcon("conv-side", "M3 4.500h14v9H9l-4 3v-3H3zM7 9h.01M10 9h.01M13 9h.01");
  ui.addIcon("conv-fork", "M6 3v14M6 9c6 0 8-1.500 8-5M3.500 5.500 6 3l2.500 2.500M11.500 6 14 3.500 16.500 6");

  const failed = (error) => banner(error.message);
  const currentId = () => state.current?.sessionId;

  // ---------- modo plano ----------

  const planCard = h("section", { class: "card conv-plan", "aria-label": "Plano proposto", hidden: true });
  $("queue").before(planCard);
  const dismissed = new Set(); // planos que a pessoa mandou continuar planejando
  let planKey = null;

  function lastPlan() {
    const { current } = state;
    if (!current || state.opening) return null;
    const { meta } = current;
    if (meta.approvalMode !== "plan" || meta.running || meta.error) return null;
    if (meta.approvals.length || meta.questions.length || meta.queued.length) return null;
    const messages = [...current.items.values()].map(({ item }) => item)
      .filter((i) => i.kind === "userMessage" || (i.kind === "agentMessage" && i.text));
    const last = messages.at(-1);
    return last?.kind === "agentMessage" ? `${current.sessionId}:${last.itemId}` : null;
  }

  const plans = new Map(); // conversa -> texto do último plano visto
  let planBody = null; // a aba "Plano", quando está na tela

  function paintPlan() {
    if (!planBody?.isConnected) return;
    const text = plans.get(currentId());
    planBody.replaceChildren(text ? h("div", { class: "agent" }, markdown(text))
      : h("p", { class: "hint" }, "Nenhum plano nesta conversa. No Modo plano (Ctrl+Shift+M), o Muse só lê, propõe um plano, e ele aparece aqui."));
  }

  ui.addIcon("conv-plan", "M6 4H4.500v13h11V4H14M7 2.500h6V5H7zM7.500 9h5M7.500 12h5M7.500 15h3");
  ui.addPanel({
    id: "plano", label: "Plano", icon: "conv-plan",
    render: (body) => {
      planBody = body;
      paintPlan();
    },
  });

  function renderPlan() {
    const key = lastPlan();
    if (key) {
      const text = state.current.items.get(key.slice(key.indexOf(":") + 1))?.item.text;
      if (plans.get(currentId()) !== text) {
        plans.set(currentId(), text);
        paintPlan();
      }
    }
    const show = Boolean(key) && !dismissed.has(key);
    planCard.hidden = !show;
    if (!show) {
      planKey = null;
      return;
    }
    if (planKey === key) return;
    planKey = key;
    const sessionId = currentId();
    const run = h("button", { class: "button primary", type: "button" }, "Aprovar e executar");
    run.addEventListener("click", async () => {
      run.disabled = true;
      try {
        await api("conversas/executar-plano", { sessionId });
        banner();
        $("input").focus();
      } catch (error) {
        run.disabled = false;
        failed(error);
      }
    });
    planCard.replaceChildren(
      h("h2", {}, icon("check"), "Plano pronto"),
      h("p", {}, "Nada foi alterado. Ao aprovar, o Muse executa o plano e volta a perguntar antes de rodar comandos."),
      h("div", { class: "choices" }, run,
        h("button", {
          class: "button", type: "button",
          onclick: () => {
            dismissed.add(key);
            renderPlan();
            $("input").focus();
          },
        }, "Continuar planejando")),
    );
  }

  /** O texto da tela inicial diz que arquivos são alterados sem perguntar; no modo plano não são. */
  function renderRules() {
    const rules = $("empty-rules");
    const mode = state.current ? state.current.meta.approvalMode : state.draft.mode;
    if (rules && mode === "plan") {
      rules.textContent = "Modo plano: ele só lê os arquivos do projeto e propõe um plano. Nada é alterado nem rodado até você aprovar.";
    }
  }

  async function usePlanMode() {
    const sessionId = currentId();
    try {
      if (sessionId) await api("session/settings", { sessionId, approvalMode: "plan" });
      else {
        state.draft.mode = "plan";
        await ui.refresh();
        renderRules();
      }
      banner();
    } catch (error) {
      failed(error);
    }
  }

  // ---------- ramificar ----------

  let forking = false;
  async function fork(sessionId = currentId()) {
    if (!sessionId) return banner("Abra uma conversa para ramificar.");
    if (forking) return;
    forking = true;
    banner();
    try {
      const copy = await api("conversas/ramificar", { sessionId });
      await ui.refresh();
      await ui.openSession(copy.sessionId);
    } catch (error) {
      failed(error);
    } finally {
      forking = false;
    }
  }

  // ---------- conversa paralela ----------

  const sides = new Map(); // conversa principal -> { sessionId, items, meta, rev, error, sending, draft }
  let drawn = null; // { body, main }
  let events = null;

  const sideOf = (main) => {
    if (!sides.has(main)) sides.set(main, { items: new Map(), meta: null, rev: 0, draft: "" });
    return sides.get(main);
  };

  /** Os avisos das conversas paralelas não passam pelo app; há um canal próprio, aberto quando precisa. */
  function listen() {
    events ??= new Promise((resolve) => {
      const source = new EventSource("/api/events");
      source.onopen = () => resolve(source);
      source.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.type !== "session") return;
        for (const [main, side] of sides) {
          if (side.sessionId !== message.sessionId || message.rev <= side.rev) continue;
          side.rev = message.rev;
          const before = requests(side.meta);
          side.meta = message.meta;
          for (const item of message.items) side.items.set(item.itemId, item);
          if (drawn?.main === main) paint();
          if (main !== currentId()) continue;
          markSide();
          if (requests(side.meta).some((id) => !before.includes(id))) ui.closeWindows();
        }
      };
    });
    return events;
  }

  const requests = (meta) => [...(meta?.approvals ?? []).map((a) => a.approvalId), ...(meta?.questions ?? []).map((q) => q.userInputId)];
  /** Ponto na aba e no botão do painel enquanto a conversa paralela espera uma resposta. */
  const markSide = () => ui.badgePanel("paralela", requests(sides.get(currentId())?.meta).length > 0);
  ui.onChange(markSide);

  async function ask(main, text) {
    const side = sideOf(main);
    side.sending = text;
    side.error = null;
    paint();
    try {
      await listen();
      if (!side.sessionId) {
        const view = await api("conversas/paralela", { sessionId: main });
        Object.assign(side, { sessionId: view.sessionId, rev: view.rev, meta: view.meta });
      }
      await api("session/send", { sessionId: side.sessionId, text });
    } catch (error) {
      side.error = error.message;
      side.draft = text;
    }
    side.sending = null;
    paint();
  }

  const call = (route, body, side) => api(route, body).catch((error) => {
    side.error = error.message;
    paint();
  });

  function sideApproval(side, approval) {
    const { subject } = approval;
    const what = subject.kind === "network" ? [`Acessar este endereço?`, subject.host]
      : subject.kind === "fileAccess" ? ["Ler este arquivo?", subject.path]
        : [`Usar a ferramenta ${approval.toolName}?`, approval.rawArgs];
    return h("div", { class: "card approval" },
      h("h2", {}, icon("shield"), what[0]),
      h("pre", {}, reveal(what[1])),
      h("div", { class: "choices" }, approval.choices.filter((c) => ["approved", "denied", "abort"].includes(c.decision)).map((choice) =>
        h("button", {
          class: choice.decision === "approved" ? "button primary" : "button", type: "button",
          onclick: () => call("session/approve", {
            sessionId: side.sessionId, approvalId: approval.approvalId, requirement: approval.requirement, choiceId: choice.choiceId,
          }, side),
        }, choice.decision === "approved" ? "Permitir desta vez" : "Recusar"))));
  }

  function sideQuestion(side, { userInputId, questions }) {
    const form = h("form", { class: "card" }, questions.map((q) => h("fieldset", {}, h("legend", {}, q.question),
      q.options.map((o) => h("label", { class: "option" },
        h("input", { type: q.selection.mode === "multiple" ? "checkbox" : "radio", name: q.id, value: o.label }), h("span", {}, o.label))),
      h("input", { type: "text", name: `${q.id}:text`, maxLength: 500, placeholder: "Ou escreva sua resposta", "aria-label": q.question }))),
    h("div", { class: "choices" }, h("button", { class: "button primary", type: "submit" }, "Responder")));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const answers = questions.map((q) => {
        const freeText = data.get(`${q.id}:text`).trim();
        const picked = data.getAll(q.id);
        if (freeText) return { questionId: q.id, freeText };
        if (!picked.length) return null;
        return q.selection.mode === "multiple" ? { questionId: q.id, selectedLabels: picked } : { questionId: q.id, selectedLabel: picked[0] };
      });
      if (!answers.includes(null)) call("session/answer", { sessionId: side.sessionId, userInputId, answers }, side);
    });
    return form;
  }

  function sideMessage(item) {
    if (item.kind === "userMessage") return h("div", { class: "user" }, h("div", { class: "user-text" }, item.displayText ?? item.text ?? ""));
    if (item.kind === "agentMessage" && item.text) return h("div", { class: "agent" }, markdown(item.text));
    if (item.kind === "toolCall") {
      let args = {};
      try {
        args = JSON.parse(item.args) ?? {};
      } catch {
        // argumentos ainda chegando
      }
      const detail = args.path ?? args.file_path ?? args.pattern ?? args.query ?? args.url ?? "";
      const name = item.bashTitle ?? TOOL_NAMES[item.tool] ?? item.tool ?? "Ação";
      return h("p", { class: "conv-tool", title: reveal(detail) }, h("span", {}, name), h("code", {}, reveal(detail)));
    }
    return null;
  }

  /** Redesenha a lista de mensagens da conversa paralela que está na tela. */
  function paint() {
    if (!drawn?.body.isConnected) return;
    const { body, main } = drawn;
    const side = sideOf(main);
    const list = body.querySelector(".conv-messages");
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    const { meta } = side;
    const waiting = meta && (meta.approvals.length || meta.questions.length);
    const messages = [...side.items.values()].map(sideMessage).filter(Boolean);
    // Não recriar um cartão de pergunta que a pessoa está preenchendo.
    const keep = list.querySelector("form.card")?.contains(document.activeElement);
    if (keep) return;
    list.replaceChildren(...[
      ...messages,
      side.sending && !messages.length && h("div", { class: "user" }, h("div", { class: "user-text" }, side.sending)),
      !messages.length && !side.sending && h("p", { class: "hint" }, "Pergunte algo sem interromper a conversa principal: o que um arquivo faz, por que ele escolheu um caminho, o que significa um erro."),
      ...(meta?.approvals ?? []).map((a) => sideApproval(side, a)),
      ...(meta?.questions ?? []).map((q) => sideQuestion(side, q)),
      (side.error ?? meta?.error) && h("p", { class: "turn-error", role: "alert" }, side.error ?? meta.error),
      (side.sending || meta?.running) && h("p", { class: waiting ? "activity waiting" : "activity", role: "status" },
        h("span", { class: "dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
        h("span", {}, waiting ? "Aguardando sua resposta" : side.sessionId ? "Pensando" : "Abrindo"),
        !waiting && meta?.running && h("button", {
          class: "link", type: "button", onclick: () => call("session/stop", { sessionId: side.sessionId }, side),
        }, "Parar")),
    ].filter(Boolean));
    if (stick) list.scrollTop = list.scrollHeight;
    body.querySelector(".conv-send").disabled = Boolean(side.sending);
    body.querySelector(".conv-new").hidden = !side.sessionId;
    const input = body.querySelector("textarea");
    if (side.error && side.draft && !input.value) input.value = side.draft;
  }

  function renderSide(body) {
    const main = currentId();
    body.classList.add("conv-side");
    if (!main) {
      drawn = null;
      body.replaceChildren(h("p", { class: "hint" }, "Abra uma conversa (ou mande a primeira mensagem) para perguntar algo de lado."));
      return;
    }
    drawn = { body, main };
    const side = sideOf(main);
    const input = h("textarea", { rows: 2, placeholder: "Pergunte de lado", "aria-label": "Mensagem da conversa paralela" });
    input.value = side.draft;
    input.addEventListener("input", () => { side.draft = input.value; });
    const form = h("form", { class: "conv-form" }, input,
      h("button", { class: "send conv-send", type: "submit", "aria-label": "Perguntar", title: "Perguntar (Enter)" }, icon("enter")));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text || side.sending) return;
      input.value = "";
      side.draft = "";
      ask(main, text);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      } else if (event.key === "Escape") {
        // Sem isto o Esc pararia a conversa principal.
        event.preventDefault();
        event.stopPropagation();
        if (side.meta?.running) call("session/stop", { sessionId: side.sessionId }, side);
        else ui.closePanel();
      }
    });
    body.replaceChildren(
      h("p", { class: "hint conv-about" }, "Só lê, e não volta para a conversa principal. ",
        h("button", {
          class: "link conv-new", type: "button", title: "Começa outra, sabendo o que a conversa principal sabe agora",
          onclick: () => {
            sides.delete(main);
            markSide();
            renderSide(body);
          },
        }, "Começar outra")),
      h("div", { class: "conv-messages", "aria-live": "polite" }),
      form,
    );
    paint();
  }

  ui.addPanel({ id: "paralela", label: "Conversa paralela", icon: "conv-side", render: renderSide });

  function toggleSide() {
    ui.openPanel("paralela");
    drawn?.body.querySelector("textarea")?.focus();
  }

  // ---------- cópias separadas (worktrees) ----------

  let copies = [];
  async function loadCopies() {
    copies = (await api("conversas/copias")).copies;
    renderWhere();
    return copies;
  }

  const under = (folder, root) => {
    const a = (folder ?? "").toLowerCase();
    const b = (root ?? "").toLowerCase();
    return Boolean(b) && (a === b || a.startsWith(`${b}\\`) || a.startsWith(`${b}/`));
  };
  const copyOf = (folder) => copies.find((c) => under(folder, c.root) || samePath(folder, c.project));

  // Abaixo da caixa só aparece quando a conversa está numa cópia; escolher uma cópia fica no menu de pasta.
  const where = h("button", { class: "chip conv-where", type: "button", "aria-haspopup": "menu", hidden: true, onclick: () => whereMenu() });
  document.querySelector(".below-left").append(where);

  // "Nenhuma pasta": não há projeto para copiar.
  const noProject = () => {
    const folder = ui.folder();
    return !folder || (state.overview.noFolders ?? []).some((p) => samePath(p, folder));
  };

  function renderWhere() {
    const copy = copyOf(ui.folder());
    where.hidden = !copy;
    where.replaceChildren(h("span", {}, copy ? "Cópia separada" : "Local"), icon("chevron"));
    where.title = copy ? `Trabalhando numa cópia, no branch ${copy.branch}. A pasta original não muda.`
      : noProject() ? "Trabalhando neste computador" : "Trabalhando direto na pasta do projeto";
  }

  async function openFolder(folder) {
    const { path } = await api("projects/add", { path: folder });
    await ui.refresh();
    ui.newConversation(path);
  }

  let creating = false;
  async function createCopy() {
    const from = currentId() ? { sessionId: currentId() } : { project: state.draft.project };
    if (!from.sessionId && !from.project) return banner("Escolha a pasta do projeto primeiro.");
    if (creating) return;
    creating = true;
    banner();
    where.hidden = false;
    where.replaceChildren(h("span", {}, "Copiando…"));
    try {
      const { copy, pending } = await api("conversas/copias/criar", from);
      await loadCopies();
      await ui.refresh();
      ui.newConversation(copy.project);
      $("transcript").querySelector(".empty")?.append(h("p", { class: "conv-note" },
        `Cópia criada no branch ${copy.branch}. O que o Muse fizer aqui não mexe na pasta original.`,
        pending > 0 && ` Atenção: a cópia parte do último commit; ${pending === 1 ? "1 alteração não salva ficou" : `${pending} alterações não salvas ficaram`} só na pasta original.`));
    } catch (error) {
      failed(error);
    } finally {
      creating = false;
      renderWhere();
    }
  }

  function whereMenu() {
    if (noProject()) {
      return menu(where, [
        { title: "Onde trabalhar" },
        h("p", { class: "hint" }, "Neste computador. A cópia separada só existe para pastas de projeto."),
        "-",
        { label: "Gerenciar cópias…", run: () => manageCopies() },
      ]);
    }
    const folder = ui.folder();
    const copy = copyOf(folder);
    const usesGit = state.workspace?.git !== false;
    const separate = usesGit
      ? { label: state.current ? "Nova conversa numa cópia separada" : "Em uma cópia separada (worktree)", hint: "Copia o último commit para um branch novo; a pasta original não é tocada", run: createCopy }
      : h("p", { class: "hint" }, "Esta pasta não usa Git, então não dá para fazer uma cópia separada.");
    menu(where, [
      { title: "Onde trabalhar" },
      !state.current && { label: "Direto na pasta", checked: !copy, run: () => copy && openFolder(copy.repo).catch(failed) },
      !state.current && copy && { label: "Nesta cópia", hint: copy.name, checked: true, run: () => {} },
      state.current && h("p", { class: "hint" }, `Esta conversa fica ${copy ? `na cópia ${copy.name}` : "direto na pasta do projeto"}.`),
      separate,
      "-",
      { label: "Gerenciar cópias…", run: () => manageCopies() },
    ]);
  }

  // No menu de pasta, em "Onde roda": a chave da cópia separada.
  ui.addFolderMenuItem(() => {
    if (noProject() || state.workspace?.git === false) return null;
    const copy = copyOf(ui.folder());
    return {
      label: "Cópia separada (worktree)", checked: Boolean(copy),
      hint: copy ? `Desligar volta para a pasta original (${folderName(copy.repo)})` : "Parte do último commit, num branch novo; a pasta original não é tocada",
      run: copy ? () => openFolder(copy.repo).catch(failed) : createCopy,
    };
  });
  ui.addFolderMenuItem(() => ({ label: "Gerenciar cópias…", run: () => manageCopies() }));

  const dialog = h("dialog", { class: "conv-copies", "aria-label": "Cópias separadas do projeto" });
  document.body.append(dialog);

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function copyRow(copy, message) {
    const facts = !copy.exists ? ["a pasta não existe mais"] : [
      copy.changed ? plural(copy.changed, "alteração sem commit", "alterações sem commit") : "nada por salvar",
      copy.commits > 0 && plural(copy.commits, "commit novo", "commits novos"),
    ].filter(Boolean);
    const actions = h("div", { class: "choices" });
    const row = h("li", { class: "conv-copy" },
      h("div", {}, h("strong", {}, copy.name), h("span", { class: copy.changed ? "conv-facts warn" : "conv-facts" }, facts.join(" · "))),
      h("p", { class: "hint" }, `Branch ${copy.branch ?? "(solto)"} · de ${folderName(copy.repo)}`),
      h("p", { class: "hint conv-path", title: copy.root }, copy.root),
      actions);
    const normal = () => actions.replaceChildren(...[
      copy.exists && h("button", {
        class: "button", type: "button",
        onclick: () => {
          dialog.close();
          openFolder(copy.project).catch(failed);
        },
      }, "Nova conversa aqui"),
      h("button", { class: "button conv-delete", type: "button", onclick: confirm }, copy.exists ? "Apagar…" : "Tirar da lista"),
    ].filter(Boolean));
    const confirm = () => {
      const yes = h("button", { class: "button conv-delete conv-yes", type: "button" }, "Apagar a cópia");
      yes.addEventListener("click", async () => {
        yes.disabled = true;
        const current = ui.folder();
        try {
          const { kept } = await api("conversas/copias/apagar", { id: copy.id });
          await loadCopies();
          await ui.refresh();
          if (!state.current && under(current, copy.root)) ui.newConversation();
          drawCopies(kept ? `Cópia apagada. Os commits continuam no branch ${kept}.` : "Cópia apagada.");
        } catch (error) {
          await loadCopies().catch(() => {});
          drawCopies(error.message, copy.id);
        }
      });
      actions.replaceChildren(
        h("p", { class: "conv-confirm" }, `Apagar a pasta desta cópia? Commits feitos nela continuam no branch.`,
          copy.ignored > 0 && ` Arquivos que o Git ignora (como node_modules e .env) são apagados junto e não voltam: há ${copy.ignored}.`),
        h("button", { class: "button", type: "button", onclick: normal }, "Cancelar"),
        yes);
      yes.focus();
    };
    normal();
    if (message) actions.after(h("p", { class: "conv-error", role: "alert" }, message));
    return row;
  }

  function drawCopies(message, failedId) {
    dialog.replaceChildren(
      h("h2", {}, "Cópias separadas"),
      h("p", { class: "hint" }, "Cada cópia é uma pasta à parte, num branch próprio (git worktree). Serve para o Muse trabalhar sem mexer na pasta original."),
      message && !failedId ? h("p", { class: "conv-note", role: "status" }, message) : "",
      copies.length ? h("ul", {}, copies.map((c) => copyRow(c, c.id === failedId ? message : null)))
        : h("p", { class: "hint conv-empty" }, "Nenhuma cópia por enquanto."),
      h("div", { class: "picker-actions" }, h("button", { class: "button", type: "button", onclick: () => dialog.close() }, "Fechar")),
    );
  }

  async function manageCopies() {
    try {
      await loadCopies();
      drawCopies();
      dialog.showModal();
    } catch (error) {
      failed(error);
    }
  }

  // ---------- menus, comandos e atalhos ----------

  ui.addTitleMenuItem((sessionId) => ({ label: "Ramificar conversa", hint: "Cópia a partir daqui; esta fica como está", run: () => fork(sessionId) }));
  ui.addTitleMenuItem(() => ({ label: "Conversa paralela", hint: "Perguntar de lado, sem entrar nesta", keys: "Ctrl ;", run: toggleSide }));
  ui.addTitleMenuItem(() => (noProject() || state.workspace?.git === false ? null
    : { label: "Nova conversa numa cópia separada", run: createCopy }));
  ui.addSessionMenuItem((session) => ({
    label: "Ramificar",
    run: async () => {
      await ui.openSession(session.sessionId);
      if (currentId() === session.sessionId) await fork(session.sessionId);
    },
  }));
  ui.addCommand({ name: "plano", hint: "Só ler e propor um plano, sem alterar nada", run: usePlanMode });
  ui.addCommand({ name: "ramificar", hint: "Continuar numa cópia desta conversa", run: () => fork() });
  ui.addCommand({ name: "paralela", hint: "Perguntar de lado (Ctrl+;)", run: toggleSide });
  ui.addCommand({ name: "copias", hint: "Cópias separadas do projeto (worktrees)", run: manageCopies });
  ui.addShortcut({ ctrl: true, key: ";", run: toggleSide });

  $("help").querySelector("dl").append(h("dt", {}, h("kbd", {}, "Ctrl ;")), h("dd", {}, "Conversa paralela"));

  // A tela do app é redesenhada a cada aviso do Muse; acompanhar por aí.
  const refresh = () => {
    renderPlan();
    renderRules();
    renderWhere();
  };
  const watch = new MutationObserver(refresh);
  watch.observe($("tail"), { childList: true });
  watch.observe($("mode"), { childList: true });
  ui.onChange(refresh);
  refresh();
  loadCopies().catch(() => {});
}
