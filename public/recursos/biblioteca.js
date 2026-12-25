// Páginas "Projetos" e "Biblioteca" na barra lateral.
import { markdown } from "/markdown.js";

const KINDS = {
  documento: ["Documentos", "Documento"],
  pagina: ["Páginas", "Página"],
  imagem: ["Imagens", "Imagem"],
  planilha: ["Planilhas", "Planilha"],
  apresentacao: ["Apresentações", "Apresentação"],
};
const PAGE_SIZE = 60;
const MAX_ROWS = 100;

/** CSV simples: aspas, quebras dentro de aspas e o separador mais comum na primeira linha. */
function parseTable(text, ext) {
  const first = text.slice(0, text.indexOf("\n") + 1 || text.length);
  const count = (c) => first.split(c).length;
  const separator = ext === "tsv" ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length <= MAX_ROWS; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      rows.push([...row, cell.replace(/\r$/, "")]);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

const size = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  const [value, unit] = bytes < 1048576 ? [bytes / 1024, "KB"] : [bytes / 1048576, "MB"];
  return `${value.toLocaleString("pt-BR", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
};

export default function (ui) {
  const { h, icon, api, attempt, ago, menu, samePath } = ui;
  ui.addIcon("projetos", "M3 4h5.5v5H3zM11.5 4H17v5h-5.5zM3 11h5.5v5H3zM11.5 11H17v5h-5.5z");
  ui.addIcon("biblioteca", "M4 3.5h2.5v13H4zM8.5 3.5H11v13H8.5zM13 4.3l2.4-.6 3 12.2-2.4.6z");

  const where = (file) => `project=${encodeURIComponent(file.project)}&file=${encodeURIComponent(file.file)}`;
  const imageUrl = (file) => `/api/biblioteca/imagem?${where(file)}&v=${encodeURIComponent(file.at)}`;
  const openOutside = (project, file, como) => api("biblioteca/abrir", { project, file, como });
  const button = (label, onclick, extra = "") => h("button", { class: `button ${extra}`.trim(), type: "button", onclick }, label);
  const searchBox = (label, value, oninput) => h("input", {
    type: "text", class: "bib-search", placeholder: label, "aria-label": label, autocomplete: "off", spellcheck: false, value,
    oninput: (event) => oninput(event.target.value),
  });
  const skeleton = () => h("div", { class: "skeleton", "aria-label": "Carregando" }, h("i"), h("i"), h("i"));
  const failure = (message, retry) => h("div", { class: "bib-empty" }, h("p", {}, message), button("Tentar de novo", retry));

  /** Janela própria, presa ao <body>: continua aberta mesmo que a página por baixo mude. */
  function dialog(className, title, onClose) {
    const close = () => (onClose ? onClose() : box.close());
    const box = h("dialog", { class: `bib-dialog ${className}`, "aria-label": title },
      h("div", { class: "bib-dialog-head" }, h("h2", { title }, title),
        h("button", { class: "icon-button", type: "button", "aria-label": "Fechar", title: "Fechar (Esc)", onclick: close }, icon("x"))));
    box.addEventListener("close", () => box.remove());
    // Esc passa pelo mesmo caminho do botão: o editor pergunta antes de perder o que foi escrito.
    box.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    box.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    document.body.append(box);
    return box;
  }

  // ---------- projetos ----------

  let projectSearch = "";
  let libraryProject = "";
  let libraryType = "";
  let librarySearch = "";
  let addingFolder = false;

  // Depois de "Adicionar pasta" o programa abre uma conversa nova; daqui, a pessoa quer voltar para a lista.
  ui.onChange(() => {
    if (!addingFolder || document.getElementById("picker").open) return;
    addingFolder = false;
    setTimeout(() => ui.openPage("projetos"));
  });
  document.getElementById("picker-cancel").addEventListener("click", () => (addingFolder = false));
  document.getElementById("picker").addEventListener("cancel", () => (addingFolder = false)); // Esc

  function instructionsEditor(project) {
    let files = [];
    let current = "AGENTS.md";
    const drafts = new Map(); // nome -> texto ainda não gravado
    const box = dialog("bib-editor", `Instruções de ${project.name}`, tryClose);
    const tabs = h("div", { class: "bib-tabs", role: "tablist" });
    const note = h("p", { class: "bib-note", role: "status" });
    const area = h("textarea", { spellcheck: false, "aria-label": "Instruções do projeto" });
    const message = h("p", { class: "bib-message", role: "status" });
    const save = button("Salvar", saveCurrent, "primary");
    const reload = button("Recarregar do disco", () => load(true));
    const confirm = h("div", { class: "bib-confirm", hidden: true },
      h("span", {}, "Há mudanças não salvas."),
      button("Descartar", () => box.close()),
      button("Continuar editando", () => { confirm.hidden = true; area.focus(); }));
    box.append(
      h("p", { class: "hint" }, "Texto que o Muse lê antes de trabalhar nesta pasta: como o projeto funciona, o que fazer e o que evitar. Se existirem os dois arquivos, vale só o AGENTS.md."),
      h("p", { class: "hint" }, "Atenção: o Muse só lê estes arquivos em pastas marcadas como confiáveis. Essa confirmação aparece no terminal, ao abrir o comando muse dentro da pasta."),
      tabs, note, area, confirm,
      h("div", { class: "bib-actions" }, message, reload, button("Fechar", tryClose), save));

    const entry = (name = current) => files.find((f) => f.name === name);
    const dirty = (name) => drafts.has(name) && drafts.get(name) !== entry(name)?.text;

    function show() {
      const file = entry();
      tabs.replaceChildren(...files.map((f) => h("button", {
        type: "button", role: "tab", "aria-selected": String(f.name === current),
        onclick: () => { current = f.name; message.textContent = ""; reload.hidden = true; show(); },
      }, f.name, h("small", {}, dirty(f.name) ? "não salvo" : f.exists ? "" : "não existe"))));
      const agents = entry("AGENTS.md");
      const claude = entry("CLAUDE.md");
      note.textContent = !file.editable ? file.reason
        : current === "CLAUDE.md" && agents.exists ? "O Muse ignora este arquivo, porque existe um AGENTS.md nesta pasta."
        : current === "AGENTS.md" && !file.exists && claude.exists ? "Se você criar o AGENTS.md, o Muse passa a ignorar o CLAUDE.md."
        : !file.exists ? "Este arquivo ainda não existe. Escreva e salve para criar." : "";
      note.hidden = !note.textContent;
      area.disabled = !file.editable;
      area.value = drafts.get(current) ?? file.text;
      area.placeholder = file.editable ? "Exemplo: responda em português. Os textos do site ficam na pasta conteudo." : "";
      save.disabled = !file.editable || !dirty(current);
    }

    async function load(discard) {
      try {
        ({ files } = await api(`biblioteca/instrucoes?project=${encodeURIComponent(project.path)}`));
        if (discard) drafts.delete(current);
        else current = files.find((f) => f.exists)?.name ?? "AGENTS.md";
        message.textContent = "";
        reload.hidden = true;
        show();
      } catch (error) {
        message.textContent = error.message;
        area.disabled = true;
        save.disabled = true;
      }
    }

    async function saveCurrent() {
      const file = entry();
      if (!file || save.disabled) return;
      const name = current;
      const text = area.value;
      save.disabled = true;
      try {
        const { version } = await api("biblioteca/instrucoes", { project: project.path, name, text, version: file.version });
        Object.assign(file, { text, version, exists: true });
        drafts.delete(name);
        message.textContent = `${name} salvo.`;
        message.classList.remove("error");
        confirm.hidden = true;
        show();
        project.changed?.();
      } catch (error) {
        message.textContent = error.message;
        message.classList.add("error");
        reload.hidden = false;
        save.disabled = false;
      }
    }

    function tryClose() {
      if (files.some((f) => dirty(f.name))) confirm.hidden = false;
      else box.close();
    }

    area.addEventListener("input", () => {
      drafts.set(current, area.value);
      message.textContent = "";
      message.classList.remove("error");
      save.disabled = !dirty(current);
    });
    box.addEventListener("keydown", (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.stopPropagation(); // Ctrl+N e companhia não valem com o editor aberto
      if (event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      saveCurrent();
    });
    const unload = (event) => { if (files.some((f) => dirty(f.name))) event.preventDefault(); };
    addEventListener("beforeunload", unload);
    box.addEventListener("close", () => removeEventListener("beforeunload", unload));

    reload.hidden = true;
    area.disabled = true;
    save.disabled = true;
    box.showModal();
    load();
  }

  function renderProjects(container) {
    let alive = true;
    let list = null;
    const grid = h("div", { class: "bib-grid bib-projects" }, skeleton());
    container.replaceChildren(h("div", { class: "bib" },
      h("div", { class: "bib-head" },
        h("h2", {}, "Projetos"),
        searchBox("Procurar projeto", projectSearch, (value) => { projectSearch = value; draw(); }),
        button("Adicionar pasta", () => { addingFolder = true; ui.pickFolder(); })),
      h("p", { class: "hint" }, "Cada pasta em que você trabalha com o Muse."),
      grid));

    function card(project) {
      const more = h("button", {
        class: "icon-button", type: "button", "aria-label": `Mais opções de ${project.name}`, "aria-haspopup": "menu", title: "Mais opções",
      }, icon("more"));
      more.addEventListener("click", () => menu(more, [
        project.exists && { label: "Ver arquivos na biblioteca", run: () => { libraryProject = project.path; libraryType = ""; librarySearch = ""; ui.openPage("biblioteca"); } },
        project.exists && { label: "Abrir a pasta no computador", run: () => attempt(() => openOutside(project.path, undefined, "pasta")) },
        { label: "Tirar da lista", hint: "Nada é apagado. As conversas desta pasta somem da barra lateral até você adicionar a pasta de novo.", run: () => attempt(async () => {
          await api("projects/remove", { path: project.path });
          await ui.refresh();
          await load();
        }) },
      ]));
      const count = project.conversations;
      return h("article", { class: "bib-card" },
        h("div", { class: "bib-card-head" },
          icon("folder"),
          h("h3", { title: project.name }, project.name),
          more),
        h("p", { class: "bib-path", title: project.path }, h("span", {}, project.path)),
        h("p", { class: "bib-facts" },
          h("span", {}, count ? `${count} ${count === 1 ? "conversa" : "conversas"}` : "Nenhuma conversa"),
          project.lastAt && h("span", { title: new Date(project.lastAt).toLocaleString("pt-BR") }, `Última atividade ${ago(project.lastAt)}`),
          project.branch && h("span", { class: "bib-branch", title: `Branch ${project.branch}` }, icon("branch"), h("span", {}, project.branch))),
        project.exists
          ? h("p", { class: "bib-facts" }, h("span", {}, project.instructions.length ? `Instruções: ${project.instructions.join(" e ")}` : "Sem instruções do projeto"))
          : h("p", { class: "bib-warning" }, "A pasta não foi encontrada no computador."),
        h("div", { class: "bib-card-actions" },
          h("button", { class: "button primary", type: "button", disabled: !project.exists, onclick: () => ui.newConversation(project.path) }, "Nova conversa"),
          h("button", { class: "button", type: "button", disabled: !project.exists, onclick: () => instructionsEditor({ ...project, changed: load }) }, "Instruções")));
    }

    function draw() {
      if (!list) return;
      const wanted = projectSearch.trim().toLowerCase();
      const shown = list.filter((p) => !wanted || p.name.toLowerCase().includes(wanted) || p.path.toLowerCase().includes(wanted));
      grid.replaceChildren(...(shown.length ? shown.map(card) : [h("div", { class: "bib-empty" }, h("p", {}, list.length
        ? "Nenhum projeto com esse nome."
        : "Nenhum projeto ainda. Use Adicionar pasta para escolher a primeira."))]));
    }

    async function load() {
      try {
        const result = await api("biblioteca/projetos");
        if (!alive) return;
        list = result.projects;
        draw();
      } catch (error) {
        if (alive) grid.replaceChildren(failure(error.message, load));
      }
    }

    load();
    return () => { alive = false; };
  }

  // ---------- biblioteca ----------

  function showPreview(file) {
    const box = dialog("bib-preview", file.name);
    const folder = file.file.includes("/") ? file.file.slice(0, file.file.lastIndexOf("/")) : "";
    const content = h("div", { class: "bib-content", tabIndex: 0 }, skeleton());
    const message = h("p", { class: "bib-message error", role: "alert" });
    const act = (como) => () => openOutside(file.project, file.file, como).then(
      () => (message.textContent = ""), (error) => (message.textContent = error.message));
    box.append(
      h("p", { class: "hint bib-where" }, [file.projectName, folder, size(file.size), `modificado ${ago(file.at)}`].filter(Boolean).join(" · ")),
      content,
      h("div", { class: "bib-actions" }, message, button("Abrir na pasta", act("pasta")), button("Abrir no programa padrão", act("programa"), "primary")));
    box.showModal();

    api(`biblioteca/previa?${where(file)}`).then((preview) => {
      const none = (text) => h("p", { class: "bib-none" }, text);
      let body;
      if (preview.kind === "imagem") body = h("img", { class: "bib-image", src: imageUrl(file), alt: file.name });
      else if (preview.kind === "markdown") body = h("div", { class: "agent" }, markdown(preview.text));
      else if (preview.kind === "tabela") {
        const [head = [], ...rows] = parseTable(preview.text, preview.ext);
        body = h("div", { class: "table" }, h("table", {},
          h("thead", {}, h("tr", {}, head.map((c) => h("th", {}, c)))),
          h("tbody", {}, rows.slice(0, MAX_ROWS - 1).map((row) => h("tr", {}, row.map((c) => h("td", {}, c)))))));
        if (rows.length >= MAX_ROWS) preview.truncated = true;
      } else if (preview.kind === "codigo") body = h("pre", {}, h("code", {}, preview.text));
      else body = none("Este tipo de arquivo não tem prévia aqui. Abra no programa do seu computador.");
      content.replaceChildren(...[
        ["html", "htm"].includes(preview.ext) && h("p", { class: "hint" }, "Por segurança, a página aparece como código. Para vê-la montada, use Abrir no programa padrão."),
        body,
        preview.truncated && h("p", { class: "hint" }, "Mostrando só o começo do arquivo."),
      ].filter(Boolean));
    }).catch((error) => content.replaceChildren(h("p", { class: "bib-none" }, error.message)));
  }

  function tile(file) {
    const folder = file.file.includes("/") ? file.file.slice(0, file.file.lastIndexOf("/")) : "";
    const badge = () => h("span", { class: "bib-ext" }, file.ext.toUpperCase());
    let thumb = badge();
    if (file.type === "imagem" && file.size <= 8 * 1024 * 1024) {
      thumb = h("img", { src: imageUrl(file), alt: "", loading: "lazy", decoding: "async", onerror: (event) => event.target.replaceWith(badge()) });
    }
    return h("button", { class: `bib-tile ${file.type}`, type: "button", title: `${file.projectName} / ${file.file}`, onclick: () => showPreview(file) },
      h("span", { class: "bib-thumb" }, thumb),
      h("span", { class: "bib-name" }, file.name),
      h("span", { class: "bib-sub" }, [file.projectName, folder].filter(Boolean).join(" / ")),
      h("span", { class: "bib-sub" }, `${KINDS[file.type][1]} · ${ago(file.at)}`));
  }

  function renderLibrary(container) {
    let alive = true;
    let data = null;
    let limit = PAGE_SIZE;
    const chips = h("div", { class: "bib-chips", role: "group", "aria-label": "Tipo de arquivo" });
    const select = h("select", { "aria-label": "Projeto", onchange: (event) => { libraryProject = event.target.value; limit = PAGE_SIZE; draw(); } });
    const notes = h("div", { class: "bib-notes" });
    const grid = h("div", { class: "bib-grid bib-files" }, skeleton());
    const more = h("div", { class: "bib-more" });
    container.replaceChildren(h("div", { class: "bib" },
      h("div", { class: "bib-head" },
        h("h2", {}, "Biblioteca"),
        searchBox("Procurar arquivo", librarySearch, (value) => { librarySearch = value; limit = PAGE_SIZE; draw(); }),
        select,
        button("Atualizar", () => load())),
      h("p", { class: "hint" }, "Documentos, páginas, imagens, planilhas e apresentações que estão nas pastas dos seus projetos, dos mais recentes para os mais antigos. Inclui o que o Muse criou e o que já estava lá."),
      chips, notes, grid, more));

    function draw() {
      if (!data) return;
      if (libraryProject && !data.projects.some((p) => samePath(p.path, libraryProject))) libraryProject = "";
      select.replaceChildren(h("option", { value: "" }, "Todos os projetos"),
        ...data.projects.map((p) => h("option", { value: p.path }, p.name)));
      select.value = libraryProject;

      const wanted = librarySearch.trim().toLowerCase();
      const matching = data.files.filter((f) => (!libraryProject || samePath(f.project, libraryProject)) && (!wanted || f.file.toLowerCase().includes(wanted)));
      chips.replaceChildren(...[["", "Tudo"], ...Object.entries(KINDS).map(([id, [plural]]) => [id, plural])].map(([id, label]) => h("button", {
        type: "button", "aria-pressed": String(libraryType === id), "data-type": id,
        onclick: () => { libraryType = id; limit = PAGE_SIZE; draw(); chips.querySelector(`[data-type="${id}"]`).focus(); },
      }, label, h("span", { class: "number" }, String(id ? matching.filter((f) => f.type === id).length : matching.length)))));

      const shown = matching.filter((f) => !libraryType || f.type === libraryType);
      grid.replaceChildren(...(shown.length ? shown.slice(0, limit).map(tile) : [h("div", { class: "bib-empty" }, h("p", {},
        data.files.length ? "Nada com esse filtro." : "Ainda não há documentos, páginas, imagens ou planilhas nas pastas dos projetos."))]));
      more.replaceChildren(...(shown.length > limit ? [button(`Mostrar mais (${shown.length - limit})`, () => { limit += PAGE_SIZE; draw(); })] : []));
      notes.replaceChildren(...data.notes.map((text) => h("p", { class: "hint" }, text)));
    }

    async function load() {
      try {
        const result = await api("biblioteca/arquivos");
        if (!alive) return;
        data = result;
        draw();
      } catch (error) {
        if (alive) grid.replaceChildren(failure(error.message, load));
      }
    }

    load();
    return () => { alive = false; };
  }

  ui.addPage({ id: "projetos", label: "Projetos", icon: "projetos", render: renderProjects });
  ui.addPage({ id: "biblioteca", label: "Biblioteca", icon: "biblioteca", render: renderLibrary });
}
