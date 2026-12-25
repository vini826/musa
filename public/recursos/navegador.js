// Painel "Navegador": o site que está sendo feito neste computador, ao lado da conversa.
//
// Segurança: cookie não separa portas, e o Muse Web se identifica por cookie. Duas barreiras:
// 1. o site é carregado pelo OUTRO nome do computador ("localhost" quando o Muse Web está em "127.0.0.1");
// 2. o quadro é "credentialless": começa sem cookie nenhum, mesmo que o site pule sozinho para 127.0.0.1.

const ICONS = {
  "web-globe": "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M3 10h14M10 3c-4.5 4.500-4.500 9.500 0 14M10 3c4.500 4.500 4.500 9.500 0 14",
  "web-back": "M16 10H4M9 5l-5 5 5 5",
  "web-out": "M11.5 3.500h5v5M16.500 3.500 9.500 10.500M14.500 12v3.500a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H8",
  "web-home": "M3.500 9.500 10 4l6.500 5.500M5.500 8.500V16h9V8.500",
};

const SIZES = {
  fit: { label: "Ajustar", hint: "Usar o espaço do painel" },
  phone: { label: "Celular", width: 375, height: 812 },
  tablet: { label: "Tablet", width: 768, height: 1024 },
  computer: { label: "Computador", width: 1280 },
};

const LOCAL_NAMES = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];
// Sem "allow-top-navigation": o site não consegue trocar a página do Muse Web.
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

export default function (ui) {
  const { h, icon, store } = ui;
  const previewHost = location.hostname === "localhost" ? "127.0.0.1" : "localhost";
  const memory = new Map(); // pasta -> { entry, past }
  let view = null; // o painel desenhado: { body, go }
  let wanted = null; // endereço a abrir assim que o painel aparecer

  for (const [name, path] of Object.entries(ICONS)) ui.addIcon(name, path);

  /** O endereço de um link, se for um site deste computador (e não o próprio Muse Web). */
  function localAddress(href) {
    try {
      const url = new URL(href);
      if (url.protocol !== "http:" || !LOCAL_NAMES.includes(url.hostname)) return null;
      if ((url.port || "80") === (location.port || "80")) return null;
      return `${url.host}${url.pathname}${url.search}${url.hash}`;
    } catch {
      return null;
    }
  }

  function openHere(entry) {
    if (view?.body.isConnected) return view.go(entry);
    wanted = entry;
    ui.openPanel("navegador");
  }

  /** Portas que apareceram na conversa: o servidor do site costuma imprimir o endereço. */
  function mentioned() {
    const found = [];
    for (const { item } of ui.state.current?.items.values() ?? []) {
      const text = `${item.text ?? ""} ${item.visibleOutput ?? ""} ${item.commandText ?? ""}`
        .replace(/(\u001b|\\u001b)\[[0-9;]*m/g, ""); // cores do terminal no meio do endereço
      for (const [, port] of text.matchAll(/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/gi)) found.push(port);
    }
    return [...new Set(found.reverse())].filter((port) => port !== location.port).slice(0, 20);
  }

  const textOf = (entry) => (!entry ? "" : entry.type === "file" ? `arquivo: ${entry.file}` : entry.address);

  function entryFrom(text) {
    const value = text.trim();
    if (!value) return null;
    if (/^arquivo:/i.test(value)) return { type: "file", file: value.replace(/^arquivo:\s*/i, "") };
    if (/\.html?$/i.test(value) && !value.includes(":") && !/^(localhost|127\.)/i.test(value)) return { type: "file", file: value };
    return { type: "site", address: value };
  }

  function draw(body) {
    const folder = ui.folder() ?? "";
    let saved = memory.get(folder);
    if (!saved) {
      let entry = null;
      try {
        entry = JSON.parse(store.get(`navegador:${folder}`, "null"));
      } catch {
        // endereço guardado estragado: começa do zero
      }
      memory.set(folder, saved = { entry, past: [] });
    }

    let size = store.get("navegador:tamanho", "fit");
    if (!SIZES[size]) size = "fit";
    let frame = null;
    let base = null; // tamanho do histórico quando o site carregou
    let backs = 0;
    let seq = 0;
    let listing = false; // a lista de sites foi aberta pelo botão, por cima do que estava

    const button = (name, label, onclick) => h("button", { class: "icon-button", type: "button", title: label, "aria-label": label, onclick }, icon(name));
    const address = h("input", {
      type: "text", class: "web-address", placeholder: "localhost:3000 ou página.html", "aria-label": "Endereço",
      spellcheck: false, autocomplete: "off",
    });
    const outside = h("a", {
      class: "icon-button web-out", target: "_blank", rel: "noopener noreferrer", hidden: true,
      title: "Abrir no navegador de fora", "aria-label": "Abrir no navegador de fora",
    }, icon("web-out"));
    const reload = button("refresh", "Recarregar", () => (saved.entry ? show(saved.entry) : home()));
    const bar = h("form", { class: "web-bar" },
      button("web-back", "Voltar", back),
      reload,
      address,
      button("web-home", "Sites e páginas disponíveis", () => home()),
      outside);
    const measure = h("span", { class: "web-measure number" });
    const sizes = h("div", { class: "web-sizes", role: "group", "aria-label": "Tamanho da tela" },
      Object.entries(SIZES).map(([id, { label, hint, width }]) => h("button", {
        type: "button", class: "web-size", "data-size": id, "aria-pressed": String(id === size),
        title: hint ?? `${width} pontos de largura`,
        onclick: () => {
          size = id;
          store.set("navegador:tamanho", id);
          for (const b of sizes.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.size === id));
          layout();
        },
      }, label)),
      measure);
    const stage = h("div", { class: "web-stage" });
    body.classList.add("web-body");
    body.append(bar, sizes, stage);

    function layout() {
      if (!frame) return;
      const holder = frame.parentElement;
      stage.dataset.size = size;
      if (size === "fit") {
        holder.style.cssText = "";
        frame.style.cssText = "";
        measure.textContent = `${frame.clientWidth} px`;
        return;
      }
      const { width, height } = SIZES[size];
      const room = { width: stage.clientWidth - 24, height: stage.clientHeight - 24 };
      if (room.width <= 0 || room.height <= 0) return;
      const scale = Math.min(1, room.width / width);
      const tall = Math.floor(Math.min(height ?? Infinity, room.height / scale));
      holder.style.cssText = `width:${Math.round(width * scale)}px;height:${Math.round(tall * scale)}px`;
      frame.style.cssText = `width:${width}px;height:${tall}px;transform:scale(${scale})`;
      measure.textContent = scale < 1 ? `${width} px · ${Math.round(scale * 100)}%` : `${width} px`;
    }
    new ResizeObserver(layout).observe(stage);

    function clear() {
      frame = null;
      listing = false;
      base = null;
      backs = 0;
      delete stage.dataset.size;
      sizes.hidden = true;
      outside.hidden = true;
    }

    /** `link` é o endereço limpo, para abrir fora. */
    function mount(url, link = url) {
      clear();
      const created = h("iframe", { class: "web-frame", title: "Site em visualização" });
      created.setAttribute("sandbox", SANDBOX);
      created.setAttribute("credentialless", "");
      created.addEventListener("load", () => {
        if (created === frame) base ??= history.length;
      });
      created.src = url;
      frame = created;
      sizes.hidden = false;
      outside.hidden = false;
      outside.href = link;
      stage.replaceChildren(h("div", { class: "web-device" }, frame));
      layout();
    }

    async function show(entry) {
      const mine = ++seq;
      saved.entry = entry;
      store.set(`navegador:${folder}`, JSON.stringify(entry));
      address.value = textOf(entry);
      clear();
      stage.replaceChildren(h("p", { class: "web-wait hint", role: "status" }, "Abrindo…"));
      try {
        if (entry.type === "file") {
          const where = Object.fromEntries(new URLSearchParams(ui.where() ?? ""));
          const { port, path } = await ui.api("navegador/arquivo", { ...where, file: entry.file });
          if (mine === seq) mount(`http://${previewHost}:${port}${path}`);
          return;
        }
        const site = await ui.api(`navegador/conferir?address=${encodeURIComponent(entry.address)}&via=${previewHost}`);
        if (mine !== seq) return;
        const url = `http://${previewHost}:${site.port}${site.path}`;
        // Sem apagar o que a pessoa já estiver digitando.
        if (document.activeElement !== address) address.value = `${previewHost}:${site.port}${site.path === "/" ? "" : site.path}`;
        if (!site.up) {
          return home(`Nada respondeu em ${previewHost}:${site.port}. Confira se o servidor do site está ligado (você pode pedir ao Muse para ligar).`, entry);
        }
        if (site.blocked) {
          clear();
          outside.hidden = false;
          outside.href = url;
          return stage.replaceChildren(h("div", { class: "web-home" },
            h("p", { class: "web-notice" }, "Este site não deixa ser mostrado dentro de outra página."),
            h("a", { class: "button", href: url, target: "_blank", rel: "noopener noreferrer" }, "Abrir no navegador de fora")));
        }
        // Sem a marca, o navegador mostraria a versão guardada em vez da que o Muse acabou de alterar.
        const [page, ...hash] = url.split("#");
        const fresh = `${page}${page.includes("?") ? "&" : "?"}_atualizado=${Date.now()}`;
        mount(site.cacheable ? [fresh, ...hash].join("#") : url, url);
      } catch (error) {
        if (mine === seq) home(error.message);
      }
    }

    function go(entry) {
      if (saved.entry && textOf(saved.entry) !== textOf(entry)) saved.past.push(saved.entry);
      saved.past = saved.past.slice(-30);
      return show(entry);
    }

    function back() {
      // Primeiro as páginas visitadas dentro do site (links clicados); depois os endereços anteriores.
      const within = frame && base !== null ? history.length - base - backs : 0;
      if (within > 0) {
        backs += 1;
        return history.back();
      }
      // Na lista de sites, "voltar" retorna ao que estava aberto.
      if (listing && saved.entry) return show(saved.entry);
      const previous = saved.past.pop();
      if (previous) return show(previous);
      return home();
    }

    /** Sites respondendo e páginas da pasta. `notice` explica por que o endereço não abriu. */
    async function home(notice, retry) {
      const mine = ++seq;
      clear();
      listing = !notice;
      const sites = h("div", { class: "web-list" }, h("p", { class: "hint" }, "Procurando…"));
      const files = h("div", { class: "web-list" }, h("p", { class: "hint" }, "Procurando…"));
      stage.replaceChildren(h("div", { class: "web-home" },
        notice
          ? h("p", { class: "web-notice", role: "alert" }, notice)
          : h("p", { class: "hint" }, "Veja aqui o site que está sendo feito neste computador, sem sair da conversa."),
        retry && h("button", { class: "button", type: "button", onclick: () => show(retry) }, "Tentar de novo"),
        h("h3", {}, "Sites respondendo agora"), sites,
        h("h3", {}, "Páginas .html desta pasta"), files,
        h("button", { class: "link", type: "button", onclick: () => home(notice, retry) }, "Procurar de novo")));

      const item = (label, detail, entry) => h("button", { class: "web-item", type: "button", onclick: () => go(entry) },
        icon("web-globe"), h("span", { class: "web-item-name" }, label), h("small", {}, detail));
      const where = ui.where();

      ui.api(`navegador/portas?extra=${mentioned().join(",")}`).then(({ ports }) => {
        if (mine !== seq) return;
        ports.sort((a, b) => b.mentioned - a.mentioned || a.port - b.port);
        sites.replaceChildren(...(ports.length ? ports.map((p) => item(
          p.title || `Porta ${p.port}`,
          `${previewHost}:${p.port}${p.mentioned ? " · citado na conversa" : ""}`,
          { type: "site", address: `${previewHost}:${p.port}` },
        )) : [h("p", { class: "hint" }, "Nenhum por enquanto. Peça ao Muse: “ligue o servidor do site”.")]));
      }, (error) => mine === seq && sites.replaceChildren(h("p", { class: "hint" }, error.message)));

      if (!where) return files.replaceChildren(h("p", { class: "hint" }, "As páginas aparecem aqui quando a conversa tiver uma pasta."));
      ui.api(`navegador/paginas?${where}`).then(({ files: found }) => {
        if (mine !== seq) return;
        found.sort((a, b) => a.split("/").length - b.split("/").length || /index\.html?$/i.test(b) - /index\.html?$/i.test(a) || a.localeCompare(b));
        files.replaceChildren(...(found.length
          ? found.map((file) => item(file, "arquivo", { type: "file", file }))
          : [h("p", { class: "hint" }, "Não há arquivos .html nesta pasta.")]));
      }, (error) => mine === seq && files.replaceChildren(h("p", { class: "hint" }, error.message)));
    }

    bar.addEventListener("submit", (event) => {
      event.preventDefault();
      const entry = entryFrom(address.value);
      if (entry) go(entry);
      else home();
      address.blur();
    });
    address.addEventListener("focus", () => address.select());
    address.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // senão o Esc pararia o Muse
      address.value = textOf(saved.entry);
      address.blur();
    });

    view = { body, go };
    const first = wanted;
    wanted = null;
    if (first) go(first);
    else if (saved.entry) show(saved.entry);
    else home();
  }

  ui.addPanel({ id: "navegador", label: "Navegador", icon: "web-globe", render: draw, wide: true });
  ui.openInBrowser = (address) => { // usado quando o Muse mostra um site deste computador
    ui.closePage();
    openHere({ type: "site", address });
  };
  ui.addCommand({ name: "navegador", hint: "Ver o site que está sendo feito", run: () => view?.body.isConnected || ui.openPanel("navegador") });
  ui.addShortcut({ ctrl: true, shift: true, key: "b", run: () => ui.openPanel("navegador") });

  // Um endereço deste computador na conversa abre aqui. Com Ctrl (ou o botão do meio), abre fora.
  ui.$("transcript").addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("a[href]");
    const found = link && localAddress(link.href);
    if (!found) return;
    event.preventDefault();
    openHere({ type: "site", address: found });
  });
}
