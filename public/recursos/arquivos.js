// Painel "Arquivos" (direita): árvore da pasta do projeto, visualizador e editor simples.
// O que a pessoa editou e não salvou fica guardado por pasta, mesmo trocando de conversa ou fechando o painel.

const EVERY_MS = 3000; // confere se o arquivo aberto mudou no disco
const NARROW = 460; // abaixo disso a árvore e o arquivo não cabem lado a lado
const LINE = 20; // altura de cada linha do editor, igual à do CSS
const TOP = 8;

const FILES_ICON = "M7 3h6l3.5 3.5V14H7zM13 3v3.5h3.5M7 6H3.5v11H13v-3";
const FILE_ICON = "M5 2.5h6.5L15 6v11.5H5zM11.5 2.5V6H15";

export default function (ui) {
  const { h, icon, api } = ui;
  const folders = new Map(); // pasta -> o que estava aberto nela
  let screen = null; // o painel desenhado agora

  ui.addIcon("arq-files", FILES_ICON);
  ui.addIcon("arq-file", FILE_ICON);
  ui.addPanel({ id: "arquivos", label: "Arquivos", icon: "arq-files", wide: true, render });
  const visible = () => Boolean(screen?.root.isConnected);
  const openFiles = () => {
    ui.closePage();
    if (!visible()) ui.openPanel("arquivos");
  };
  ui.addCommand({ name: "arquivos", hint: "Ver e editar os arquivos do projeto", run: openFiles });
  ui.openFile = (path) => { // usado quando o Muse mostra um arquivo
    openFiles();
    if (screen) openFile(path);
  };
  ui.addShortcut({ ctrl: true, key: "s", run: () => visible() && save() });

  const isDirty = (file) => file.kind === "text" && file.text !== file.original;
  const current = () => screen?.store.buffers.get(screen.store.open);
  const where = () => ui.where();
  const at = (route, extra) => `arquivos/${route}?${where()}&${new URLSearchParams(extra)}`;
  const sizeText = (bytes) => (bytes < 1024 ? `${bytes} B`
    : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`);

  window.addEventListener("beforeunload", (event) => {
    if ([...folders.values()].some((store) => [...store.buffers.values()].some(isDirty))) event.preventDefault();
  });

  // ---------- montagem ----------

  function render(body) {
    body.classList.add("arq-body");
    screen = null;
    const folder = ui.folder();
    if (ui.state.opening) return body.append(h("p", { class: "hint arq-pad" }, "Abrindo a conversa…"));
    if (!folder || !where()) return body.append(h("p", { class: "hint arq-pad" }, "A pasta desta conversa é criada quando você enviar a primeira mensagem. Os arquivos aparecem aqui."));

    const key = folder.toLowerCase();
    if (!folders.has(key)) {
      folders.set(key, { open: null, expanded: new Set(), listings: new Map(), buffers: new Map(), tree: null, filter: "" });
    }
    const store = folders.get(key);

    const search = h("input", { type: "text", class: "arq-search", placeholder: "Procurar arquivo", "aria-label": "Procurar arquivo", autocomplete: "off", spellcheck: false });
    search.value = store.filter;
    const list = h("div", { class: "arq-list" });
    const tree = h("div", { class: "arq-tree" },
      h("div", { class: "arq-tools" }, search,
        h("button", { class: "icon-button", type: "button", title: "Atualizar", "aria-label": "Atualizar a lista de arquivos", onclick: () => sync(true) }, icon("refresh"))),
      list);
    const bar = h("div", { class: "arq-bar" });
    const notice = h("div", { class: "arq-notice", role: "alert", hidden: true });
    const view = h("div", { class: "arq-view" });
    const foot = h("div", { class: "arq-foot number" });
    const main = h("div", { class: "arq-main" }, bar, notice, view, foot);
    const root = h("div", { class: "arq" }, tree, main);
    body.append(root);

    screen = { root, tree, list, main, bar, notice, view, foot, store, folder, seq: 0, editor: null };
    const mine = screen;
    let typing;
    search.addEventListener("input", () => {
      store.filter = search.value;
      clearTimeout(typing);
      typing = setTimeout(() => drawTree(), 150);
    });
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && search.value) {
        event.stopPropagation();
        search.value = store.filter = "";
        drawTree();
      } else if (event.key === "Enter") {
        event.preventDefault();
        mine.list.querySelector(".arq-row")?.click();
      }
    });
    list.addEventListener("keydown", moveInTree);

    loadDir("").then(() => mine === screen && drawTree());
    for (const dir of store.expanded) loadDir(dir).then(() => mine === screen && drawTree());
    drawTree();
    drawFile();
    if (store.open && !store.buffers.has(store.open)) reload(store.open);
    else if (store.open) sync();
  }

  function layout() {
    if (!visible()) return;
    const { store, tree, main, root } = screen;
    const narrow = root.clientWidth < NARROW;
    const showTree = store.tree ?? (!narrow || !store.open);
    tree.hidden = !showTree;
    main.hidden = narrow && showTree;
    root.classList.toggle("arq-only-tree", narrow && showTree);
    root.classList.toggle("arq-open", Boolean(store.open));
  }

  // ---------- árvore ----------

  async function loadDir(dir) {
    const mine = screen;
    try {
      const listing = await api(at("lista", { dir }));
      mine.store.listings.set(dir, listing);
    } catch (error) {
      mine.store.listings.set(dir, { entries: [], more: 0, error: error.message });
      if (dir) mine.store.expanded.delete(dir);
    }
  }

  const cite = (path) => {
    ui.closePage();
    ui.insertText(`@${path} `);
  };

  function row({ path, name, type, depth, hint }) {
    const { store } = screen;
    const dir = type === "dir";
    const open = dir && store.expanded.has(path);
    const outside = type === "outside";
    const file = store.buffers.get(path);
    const button = h("button", {
      class: "arq-row", type: "button",
      title: outside ? `${path}: atalho que aponta para fora do projeto` : path,
      disabled: outside,
      "aria-expanded": dir ? String(open) : null,
      "aria-current": !dir && store.open === path ? "true" : null,
      onclick: () => (dir ? toggle(path) : openFile(path)),
    },
    h("span", { class: "arq-twist" }, dir && icon("chevron")),
    icon(dir ? "folder" : "arq-file"),
    h("span", { class: "arq-name" }, name, hint && h("small", {}, hint)),
    file && isDirty(file) && h("span", { class: "arq-dot", title: "Alterações não salvas" }));
    button.style.paddingLeft = `${6 + depth * 12}px`;
    button.dataset.path = path;
    const item = h("div", { class: "arq-item" }, button,
      !outside && h("button", {
        class: "arq-cite", type: "button", title: "Citar na mensagem", "aria-label": `Citar ${path} na mensagem`,
        onclick: () => cite(dir ? `${path}/` : path),
      }, "@"));
    if (outside) return item;
    const copy = (text) => ui.attempt(() => navigator.clipboard.writeText(text));
    return ui.onRightClick(item, button, () => [
      { label: dir ? (open ? "Fechar pasta" : "Abrir pasta") : "Abrir", run: () => (dir ? toggle(path) : openFile(path)) },
      { label: "Citar na mensagem", run: () => cite(dir ? `${path}/` : path) },
      "-",
      { label: "Copiar caminho", run: () => copy(`${screen.folder}\\${path.replaceAll("/", "\\")}`) },
      { label: "Copiar caminho no projeto", run: () => copy(path) },
    ]);
  }

  async function toggle(path) {
    const mine = screen;
    const { store } = mine;
    if (store.expanded.has(path)) store.expanded.delete(path);
    else {
      store.expanded.add(path);
      drawTree();
      await loadDir(path);
    }
    if (mine === screen) drawTree();
  }

  function levels(dir, depth, out) {
    const { store } = screen;
    const listing = store.listings.get(dir);
    const note = (text) => {
      const node = h("p", { class: "hint arq-note" }, text);
      node.style.paddingLeft = `${22 + depth * 12}px`;
      out.push(node);
    };
    if (!listing) return note("Abrindo…");
    if (listing.error) return note(listing.error);
    for (const entry of listing.entries) {
      out.push(row({ ...entry, depth }));
      if (entry.type === "dir" && store.expanded.has(entry.path)) levels(entry.path, depth + 1, out);
    }
    if (!listing.entries.length) note("Pasta vazia");
    if (listing.more) note(`Mais ${listing.more} itens não estão na lista.`);
  }

  async function drawTree() {
    if (!screen) return;
    const mine = screen;
    const { store, list } = mine;
    const query = store.filter.trim();
    let out = [];
    if (query) {
      const seq = ++mine.seq;
      const { files } = await api(`files?${where()}&q=${encodeURIComponent(query)}`).catch(() => ({ files: [] }));
      if (mine !== screen || seq !== mine.seq || store.filter.trim() !== query) return;
      out = files.map((path) => {
        const cut = path.lastIndexOf("/");
        return row({ path, name: path.slice(cut + 1), type: "file", depth: 0, hint: cut > 0 ? path.slice(0, cut) : null });
      });
      if (!out.length) out.push(h("p", { class: "hint arq-note" }, "Nenhum arquivo com esse nome."));
    } else {
      mine.seq += 1;
      levels("", 0, out);
    }
    const scroll = list.scrollTop;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    list.replaceChildren(...out);
    list.scrollTop = scroll;
    if (focused) [...list.querySelectorAll(".arq-row")].find((b) => b.dataset.path === focused)?.focus();
    layout();
  }

  function moveInTree(event) {
    const rows = [...screen.list.querySelectorAll(".arq-row:not(:disabled)")];
    const index = rows.indexOf(document.activeElement);
    if (index < 0) return;
    const open = document.activeElement.getAttribute("aria-expanded");
    if (event.key === "ArrowDown") rows[index + 1]?.focus();
    else if (event.key === "ArrowUp") rows[index - 1]?.focus();
    else if ((event.key === "ArrowRight" && open === "false") || (event.key === "ArrowLeft" && open === "true")) document.activeElement.click();
    else return;
    event.preventDefault();
  }

  // ---------- abrir, conferir e salvar ----------

  function fromServer(data) {
    return { ...data, original: data.content, text: data.content, conflict: null, code: false, scroll: [0, 0], caret: [0, 0], saving: false };
  }

  async function openFile(path) {
    const mine = screen;
    const { store } = mine;
    keepPosition();
    store.open = path;
    if (mine.root.clientWidth < NARROW) store.tree = false;
    drawTree();
    if (store.buffers.has(path)) {
      drawFile();
      return sync();
    }
    drawFile();
    await reload(path);
  }

  /**
   * Lê do disco e troca o que está guardado. `discard`: a pessoa pediu para perder a edição;
   * sem isso, o que ela digitar enquanto o arquivo é lido vira aviso em vez de sumir.
   */
  async function reload(path, { mine = screen, note, discard = false } = {}) {
    const old = mine.store.buffers.get(path);
    if (old && mine === screen && mine.store.open === path) keepPosition();
    let file;
    try {
      file = fromServer(await api(at("ler", { path })));
    } catch (error) {
      file = fromServer({ path, kind: "gone", message: error.message });
    }
    const latest = mine.store.buffers.get(path);
    if (!discard && latest && isDirty(latest)) {
      return setConflict(latest, file.kind === "gone" ? { deleted: true } : { version: file.version });
    }
    if (latest) Object.assign(file, { scroll: latest.scroll, caret: latest.caret, code: latest.code });
    file.note = note;
    mine.store.buffers.set(path, file);
    if (screen?.store !== mine.store) return; // trocou de pasta: fica guardado para quando voltar
    if (mine.store.open === path) drawFile();
    drawTree();
  }

  /** O disco mudou? Sem edição pendente, relê; com edição, avisa e deixa a pessoa escolher. */
  async function sync(listsToo) {
    if (!visible()) return;
    const mine = screen;
    if (listsToo) {
      Promise.all(["", ...mine.store.expanded].map(loadDir)).then(() => mine === screen && drawTree());
    }
    const file = current();
    if (!file || file.saving || file.checking) return;
    const before = file.version;
    file.checking = true;
    const now = await api(at("estado", { path: file.path })).catch(() => null);
    file.checking = false;
    if (!now || mine !== screen || current() !== file || file.version !== before || file.saving) return;
    if (file.kind === "gone") {
      if (now.exists) reload(file.path);
      return;
    }
    if (!now.exists) {
      if (isDirty(file)) setConflict(file, { deleted: true });
      else reload(file.path);
    } else if (now.version !== file.version) {
      if (isDirty(file)) setConflict(file, { version: now.version });
      else reload(file.path, { note: "Atualizado: o arquivo mudou no disco." });
    } else if (file.conflict) {
      file.conflict = null;
      drawNotice();
    }
  }

  function setConflict(file, conflict) {
    const same = file.conflict && file.conflict.version === conflict.version && file.conflict.deleted === conflict.deleted;
    if (same) return;
    file.conflict = conflict;
    drawNotice();
  }

  /** `over`: a versão do disco que a pessoa aceitou substituir ("" recria um arquivo apagado). */
  async function save(over) {
    const file = current();
    if (!file || file.kind !== "text" || file.readonly || file.saving) return;
    if (over === undefined && !isDirty(file)) return;
    const mine = screen;
    const sent = file.text;
    const target = Object.fromEntries(new URLSearchParams(where()));
    file.saving = true;
    drawBar();
    try {
      const result = await api("arquivos/salvar", {
        ...target, path: file.path, content: sent, version: over ?? file.version, eol: file.eol, bom: file.bom,
      });
      if (result.conflict) {
        file.conflict = { version: result.version, deleted: result.deleted, refused: true };
      } else {
        Object.assign(file, { original: sent, version: result.version, size: result.size, conflict: null, mixed: false, note: "Salvo." });
        ui.banner();
        window.dispatchEvent(new Event("focus")); // atualiza a contagem de alterações no topo
      }
    } catch (error) {
      ui.banner(error.message);
    }
    file.saving = false;
    if (screen?.store !== mine.store) return;
    drawBar();
    drawNotice();
    drawFoot();
    drawTree();
  }

  // ---------- o arquivo aberto ----------

  function keepPosition() {
    const box = screen?.editor?.box;
    const file = current();
    if (!box?.isConnected || !file) return;
    file.scroll = [box.scrollTop, box.scrollLeft];
    file.caret = [box.selectionStart, box.selectionEnd];
  }

  function drawFile() {
    const { store, view } = screen;
    const hadFocus = view.contains(document.activeElement);
    screen.editor = null;
    const file = current();
    if (!store.open) {
      view.replaceChildren(h("div", { class: "arq-empty" }, icon("arq-files"),
        h("p", {}, "Escolha um arquivo na lista para ver ou editar."),
        h("p", { class: "hint" }, "O botão @ ao lado do nome cita o arquivo na sua mensagem.")));
    } else if (!file) view.replaceChildren(h("p", { class: "hint arq-pad" }, "Abrindo…"));
    else if (file.kind === "gone") view.replaceChildren(h("p", { class: "hint arq-pad" }, file.message));
    else if (file.kind === "binary") {
      view.replaceChildren(h("p", { class: "hint arq-pad" }, `Este arquivo não é de texto (${sizeText(file.size)}), então não dá para mostrar aqui.`));
    } else if (file.kind === "large") {
      view.replaceChildren(h("p", { class: "hint arq-pad" },
        `Arquivo grande demais para abrir aqui: ${sizeText(file.size)} (limite de ${sizeText(file.limit)}).`));
    } else if (file.kind === "image") view.replaceChildren(picture(file, `data:${file.mime};base64,${file.data}`));
    else if (isSvg(file) && !file.code) {
      view.replaceChildren(picture(file, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.text)}`));
    } else view.replaceChildren(editor(file));
    drawBar();
    drawNotice();
    drawFoot();
    layout();
    if (screen.editor) {
      const { box } = screen.editor;
      box.setSelectionRange(...file.caret);
      [box.scrollTop, box.scrollLeft] = file.scroll;
      screen.editor.follow();
      if (hadFocus) box.focus({ preventScroll: true });
    }
  }

  const isSvg = (file) => file.kind === "text" && file.path.toLowerCase().endsWith(".svg");

  function picture(file, src) {
    const image = h("img", { src, alt: file.path });
    const stage = h("button", {
      class: "arq-picture", type: "button", title: "Clique para alternar entre ajustar e tamanho real",
      onclick: () => stage.classList.toggle("full"),
    }, image);
    image.addEventListener("load", () => {
      file.dimensions = `${image.naturalWidth} × ${image.naturalHeight}`;
      if (current() === file) drawFoot();
    });
    image.addEventListener("error", () => stage.replaceChildren(h("p", { class: "hint" }, "Não consegui mostrar esta imagem.")));
    return stage;
  }

  function drawBar() {
    if (!screen) return;
    const { bar, store } = screen;
    const file = current();
    const toggleTree = h("button", {
      class: "icon-button", type: "button", title: "Mostrar ou esconder a lista de arquivos", "aria-label": "Mostrar ou esconder a lista de arquivos",
      "aria-pressed": String(!screen.tree.hidden),
      onclick: () => {
        store.tree = screen.tree.hidden;
        layout();
      },
    }, icon("sidebar"));
    if (!store.open) return bar.replaceChildren(toggleTree, h("span", { class: "arq-path hint" }, "Nenhum arquivo aberto"));
    const cut = store.open.lastIndexOf("/") + 1;
    const dirty = file && isDirty(file);
    bar.replaceChildren(...[
      toggleTree,
      h("span", { class: "arq-path", title: store.open },
        h("span", { class: "arq-dir" }, store.open.slice(0, cut)), h("strong", {}, store.open.slice(cut))),
      dirty && h("span", { class: "arq-dot", title: "Alterações não salvas" }),
      file && isSvg(file) && h("button", {
        class: "button arq-small", type: "button",
        onclick: () => {
          keepPosition();
          file.code = !file.code;
          drawFile();
        },
      }, file.code ? "Imagem" : "Código"),
      h("button", { class: "icon-button arq-at", type: "button", title: "Citar na mensagem (com as linhas selecionadas)", "aria-label": "Citar este arquivo na mensagem", onclick: citeOpen }, "@"),
      dirty && h("button", {
        class: "button arq-small", type: "button", title: "Voltar ao que está no disco",
        onclick: () => reload(store.open, { discard: true }),
      }, "Descartar"),
      file?.kind === "text" && !file.readonly && h("button", {
        class: "button primary arq-small arq-save", type: "button", title: "Salvar (Ctrl+S)",
        disabled: !dirty || file.saving, onclick: () => save(),
      }, file.saving ? "Salvando…" : "Salvar"),
      h("button", {
        class: "icon-button", type: "button", title: "Fechar o arquivo", "aria-label": "Fechar o arquivo",
        onclick: () => {
          keepPosition();
          // O que não foi salvo continua guardado, com a bolinha na lista.
          if (file && !isDirty(file)) store.buffers.delete(store.open);
          store.open = null;
          store.tree = null;
          drawFile();
          drawTree();
        },
      }, icon("x")),
    ].filter(Boolean));
  }

  function citeOpen() {
    const path = screen.store.open;
    const box = screen.editor?.box;
    if (!box || box.selectionStart === box.selectionEnd) return cite(path);
    const lineOf = (index) => box.value.slice(0, index).split("\n").length;
    const first = lineOf(box.selectionStart);
    const last = lineOf(box.selectionEnd - 1);
    ui.closePage();
    ui.insertText(`@${path} (${first === last ? `linha ${first}` : `linhas ${first} a ${last}`}) `);
  }

  function drawNotice() {
    if (!screen) return;
    const { notice } = screen;
    const file = current();
    const conflict = file?.conflict;
    const show = conflict && (conflict.refused || file.dismissed !== (conflict.version ?? "apagado"));
    notice.hidden = !show;
    if (!show) return notice.replaceChildren();
    const action = (label, run) => h("button", { class: "button arq-small", type: "button", onclick: run }, label);
    const text = conflict.deleted ? "Este arquivo foi apagado do disco depois que você o abriu."
      : conflict.refused ? "Não salvei: o arquivo mudou no disco depois que você o abriu."
        : "O arquivo mudou no disco enquanto você editava.";
    notice.replaceChildren(h("p", {}, text), h("div", { class: "choices" },
      conflict.deleted
        ? action("Salvar mesmo assim", () => save(""))
        : [
          action("Recarregar do disco (perde o seu)", () => reload(file.path, { discard: true })),
          action("Salvar por cima", () => save(conflict.version)),
        ],
      action("Continuar editando", () => {
        file.dismissed = conflict.version ?? "apagado";
        conflict.refused = false;
        drawNotice();
      })));
  }

  function drawFoot() {
    if (!screen) return;
    const { foot } = screen;
    const file = current();
    foot.hidden = !file || file.kind === "gone";
    if (foot.hidden) return foot.replaceChildren();
    const box = screen.editor?.box;
    const parts = [];
    if (box) {
      const before = box.value.slice(0, box.selectionStart);
      parts.push(`Linha ${before.split("\n").length}, coluna ${before.length - before.lastIndexOf("\n")}`);
    }
    if (file.dimensions && file.kind === "image") parts.push(file.dimensions);
    parts.push(sizeText(file.size));
    if (file.kind === "text") parts.push(file.eol === "crlf" ? "CRLF" : "LF");
    const warning = file.readonly ?? (file.mixed ? "Quebras de linha misturadas: ao salvar ficam iguais." : null);
    foot.replaceChildren(...[
      h("span", {}, parts.join(" · ")),
      warning && h("span", { class: "arq-warn", title: warning }, warning),
      !warning && file.note && h("span", { class: "arq-ok", role: "status" }, file.note),
    ].filter(Boolean));
  }

  // ---------- editor ----------

  function indentOf(text) {
    if (/^\t/m.test(text)) return "\t";
    const widths = [...text.slice(0, 20_000).matchAll(/^( +)\S/gm)].map((m) => m[1].length).filter((n) => n > 1);
    const smallest = widths.length ? Math.min(...widths) : 2;
    return " ".repeat(Math.min(smallest, 8));
  }

  function editor(file) {
    const gutter = h("pre", { class: "arq-gutter", "aria-hidden": "true" });
    const mark = h("div", { class: "arq-line", "aria-hidden": "true" });
    const box = h("textarea", {
      class: "arq-text", wrap: "off", spellcheck: false, readOnly: Boolean(file.readonly),
      "aria-label": `Conteúdo de ${file.path}. Esc sai do editor.`, autocomplete: "off",
    });
    box.setAttribute("autocapitalize", "off");
    box.value = file.text;
    const unit = indentOf(file.text);
    let count = 0;

    const numbers = () => {
      const lines = box.value.split("\n").length;
      if (lines === count) return;
      count = lines;
      gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
    };
    const follow = () => {
      gutter.scrollTop = box.scrollTop;
      const line = box.value.slice(0, box.selectionStart).split("\n").length - 1;
      mark.style.transform = `translateY(${TOP + line * LINE - box.scrollTop}px)`;
    };
    const moved = () => {
      follow();
      drawFoot();
    };
    // execCommand mantém o Ctrl+Z do navegador funcionando.
    const insert = (text) => document.execCommand(text ? "insertText" : "delete", false, text);

    function indentLines(back) {
      const { selectionStart: start, selectionEnd: end, value } = box;
      if (!back && start === end) return insert(unit);
      const from = value.lastIndexOf("\n", start - 1) + 1;
      const tail = value.indexOf("\n", end > start && value[end - 1] === "\n" ? end - 1 : end);
      const to = tail < 0 ? value.length : tail;
      const block = value.slice(from, to);
      const changed = block.split("\n").map((line) => {
        if (!back) return line ? unit + line : line;
        return line.startsWith("\t") ? line.slice(1) : line.slice(Math.min(unit.length, /^ */.exec(line)[0].length));
      }).join("\n");
      if (changed === block) return;
      box.setSelectionRange(from, to);
      insert(changed);
      if (start === end) {
        const caret = Math.max(from, start - (block.length - changed.length));
        box.setSelectionRange(caret, caret);
      } else box.setSelectionRange(from, from + changed.length);
    }

    box.addEventListener("input", () => {
      const was = isDirty(file);
      file.text = box.value;
      file.note = null;
      numbers();
      moved();
      if (was !== isDirty(file)) {
        drawBar();
        drawTree();
      }
    });
    box.addEventListener("scroll", follow);
    box.addEventListener("keyup", moved);
    box.addEventListener("click", moved);
    box.addEventListener("select", moved);
    box.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        // Aqui o Esc só sai do editor: não pode parar o Muse sem querer.
        event.preventDefault();
        event.stopPropagation();
        box.blur();
      } else if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !file.readonly) {
        event.preventDefault();
        indentLines(event.shiftKey);
      } else if (event.key === "Enter" && !event.ctrlKey && !event.shiftKey && !event.altKey && !file.readonly) {
        const before = box.value.slice(0, box.selectionStart);
        const indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))[0];
        if (!indent) return;
        event.preventDefault();
        insert(`\n${indent}`);
      }
    });

    screen.editor = { box, follow };
    numbers();
    return h("div", { class: "arq-editor" }, mark, gutter, box);
  }

  // ---------- atualização ----------

  setInterval(() => {
    if (!document.hidden) sync();
  }, EVERY_MS);
  ui.on("arquivos:mudou", () => sync(true));
  window.addEventListener("focus", () => sync(true));
  window.addEventListener("resize", layout);
}
