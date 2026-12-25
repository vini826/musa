// A Musa (antes Muse Web) como programa: uma janela própria, o ícone perto do relógio e o servidor em segundo plano.
// A tela é a mesma da versão web. Ver docs/programa.md.
import { app, BrowserWindow, Menu, Tray, clipboard, dialog, nativeImage, screen, session, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { menuFor, opensOutside } from "./menu.mjs";
import { startServer } from "./servidor.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Montado, o servidor vem junto em "servidor"; no projeto, ele é a pasta de cima.
const SERVER = app.isPackaged ? path.join(HERE, "servidor") : path.join(HERE, "..");
const ICON = path.join(SERVER, "public", "icon.ico");
const APP_ID = "MuseWeb.Programa";
const DATA = path.join(process.env.MUSE_WEB_DATA || path.join(homedir(), ".muse-web"), "programa-dados");
const MEMORY = path.join(DATA, "janela.json");

// O servidor pode pedir para ser reiniciado (depois de instalar uma mudança no programa) saindo com este código.
const RESTART = 75;
process.env.MUSA_REINICIA = "1";

mkdirSync(DATA, { recursive: true });
app.setPath("userData", DATA);
app.setAppUserModelId(APP_ID);
app.commandLine.appendSwitch("lang", "pt-BR");

let window;
let tray;
let server;
let quitting = false; // a pessoa escolheu sair: fechar a janela não é mais só esconder
let finished = false;
let memory = {};
try {
  memory = JSON.parse(readFileSync(MEMORY, "utf8"));
} catch {
  // primeira vez
}

function remember(changes) {
  Object.assign(memory, changes);
  try {
    writeFileSync(MEMORY, JSON.stringify(memory));
  } catch {
    // sem gravar, a janela só volta ao tamanho padrão
  }
}

const sameOrigin = (url) => {
  try {
    return Boolean(server) && new URL(url).origin === server.url;
  } catch {
    return false;
  }
};
const openOutside = (url) => {
  if (opensOutside(url)) shell.openExternal(url).catch(() => {});
};

function show() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Só a tela do Muse Web usa microfone, avisos e copiar. O site em teste, no painel, não ganha nada. */
function guardPermissions() {
  const allowed = new Set(["media", "notifications", "clipboard-sanitized-write"]);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_, permission, answer, details) => {
    const video = details.mediaTypes?.includes("video");
    answer(allowed.has(permission) && !video && details.isMainFrame && sameOrigin(details.requestingUrl));
  });
  ses.setPermissionCheckHandler((_, permission, origin, details) =>
    allowed.has(permission) && details.mediaType !== "video" && details.isMainFrame && sameOrigin(origin));
}

/** Guarda o tamanho só se a janela ainda couber em algum monitor ligado. */
function savedBounds() {
  const b = memory.bounds;
  if (!b) return {};
  const seen = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 80);
  return seen ? b : { width: b.width, height: b.height };
}

function createWindow() {
  window = new BrowserWindow({
    width: 1280, height: 820, ...savedBounds(),
    minWidth: 420, minHeight: 480, show: false, icon: ICON, title: "Musa",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  if (memory.maximized && !hiddenStart) window.maximize();
  const { webContents: web } = window;

  web.on("context-menu", (_, params) => {
    const items = menuFor(params, {
      correct: (word) => web.replaceMisspelling(word),
      open: openOutside,
      copy: (text) => clipboard.writeText(text),
      copyImage: (x, y) => web.copyImageAt(x, y),
    });
    if (items.length) Menu.buildFromTemplate(items).popup({ window, frame: params.frame ?? undefined });
  });

  // Endereço de fora abre no navegador da pessoa; a janela nunca sai da tela do Muse Web.
  web.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  web.on("will-navigate", (event) => {
    if (sameOrigin(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });

  // Sem o menu do Electron não há mais Ctrl+R, F5 nem F12. O zoom continua existindo.
  web.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.control || input.alt) return;
    const step = { "+": 0.5, "=": 0.5, "-": -0.5 }[input.key];
    if (step === undefined && input.key !== "0") return;
    event.preventDefault();
    web.setZoomLevel(step === undefined ? 0 : Math.max(-3, Math.min(5, web.getZoomLevel() + step)));
  });

  // Arquivo editado e não salvo: a página pede para não fechar.
  web.on("will-prevent-unload", (event) => {
    show();
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning", title: "Musa", message: "Há alterações que você não salvou.",
      detail: "Se continuar, elas serão perdidas.", buttons: ["Voltar", "Continuar sem salvar"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 1) event.preventDefault();
    else quitting = false;
  });
  web.on("render-process-gone", (_, { reason }) => {
    if (reason !== "clean-exit" && !quitting) window.loadURL(server.url);
  });

  window.on("close", (event) => {
    remember({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    if (quitting) return;
    event.preventDefault();
    window.hide();
    if (memory.explained) return;
    remember({ explained: true });
    tray?.displayBalloon({
      title: "A Musa continua aberta", iconType: "info",
      content: "Ele fica aqui perto do relógio, para tarefas e rotinas não pararem. Para encerrar, clique com o botão direito no ícone e escolha Sair.",
    });
  });
  window.on("closed", () => { window = undefined; });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 32, height: 32, quality: "best" }));
  tray.setToolTip("Musa");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Abrir a Musa", click: show },
    { label: `${GO_BACK}…`, click: goBack },
    { type: "separator" },
    { label: "Sair", click: () => app.quit() },
  ]));
  tray.on("click", show);
  tray.on("balloon-click", show);
}

/** Os avisos do Windows só aparecem para programas com atalho no menu Iniciar. */
function startMenuShortcut() {
  if (process.platform !== "win32" || !app.isPackaged || process.env.MUSE_WEB_DATA) return;
  const programs = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  const file = path.join(programs, "Musa.lnk");
  try {
    rmSync(path.join(programs, "Muse Web.lnk"), { force: true }); // nome antigo, apontava para o .exe que saiu
    shell.writeShortcutLink(file, existsSync(file) ? "replace" : "create", {
      target: process.execPath, cwd: path.dirname(process.execPath), icon: process.execPath, iconIndex: 0,
      appUserModelId: APP_ID, description: "Musa",
    });
  } catch {
    // sem o atalho, só os avisos ficam de fora
  }
}

// ---------- voltar uma mudança feita pelo Muse no próprio programa ----------

const GO_BACK = "Voltar à versão anterior";

/** voltar-versao.mjs nunca é trocado por essas mudanças: funciona mesmo com a versão nova quebrada. */
async function previousVersion() {
  try {
    const tools = await import(pathToFileURL(path.join(SERVER, "voltar-versao.mjs")).href);
    const folder = tools.versionsFolder();
    const version = (await tools.listVersions(folder, SERVER)).find((v) => !v.desfeita);
    return version ? { ...version, undo: () => tools.undoLast({ folder, instalacao: SERVER }) } : null;
  } catch {
    return null;
  }
}

/** Pergunta e desfaz a última mudança. Não reinicia o servidor. */
async function undoLastChange() {
  const previous = await previousVersion();
  if (!previous) {
    await dialog.showMessageBox({
      type: "info", title: "Musa", message: "Não há versão anterior guardada.",
      detail: "Só dá para voltar mudanças que o Muse fez no programa e você instalou.", buttons: ["Fechar"], noLink: true,
    });
    return false;
  }
  const { response } = await dialog.showMessageBox({
    type: "question", title: "Musa", message: `${GO_BACK}?`,
    detail: `Desfaz a mudança instalada em ${new Date(previous.quando).toLocaleString("pt-BR")}:\n${String(previous.resumo).slice(0, 400)}\n\nA Musa reinicia e o que o Muse estiver fazendo é interrompido. As conversas continuam salvas.`,
    buttons: ["Cancelar", "Voltar"], defaultId: 0, cancelId: 0, noLink: true,
  });
  if (response !== 1) return false;
  try {
    await previous.undo();
    return true;
  } catch (error) {
    await dialog.showMessageBox({ type: "error", title: "Musa", message: "Não consegui voltar", detail: error.message, buttons: ["Fechar"], noLink: true });
    return false;
  }
}

async function goBack() {
  if (!(await undoLastChange())) return;
  await server?.stop();
  if (!(await connect())) return app.quit();
  window?.loadURL(server.entrada);
}

/** Sobe o servidor, perguntando de novo enquanto a pessoa quiser tentar. */
async function connect() {
  for (;;) {
    try {
      server = await startServer({ folder: SERVER, log: path.join(DATA, "servidor.log"), onExit: serverDied });
      if (quitting) return false;
      return true;
    } catch (error) {
      if (quitting) return false;
      const old = error.code === "JA_ABERTO";
      const buttons = ["Tentar de novo", !old && (await previousVersion()) && GO_BACK, "Sair"].filter(Boolean);
      const { response } = await dialog.showMessageBox({
        type: old ? "info" : "error", title: "Musa", icon: undefined,
        message: old ? "A versão antiga (Muse Web) está aberta" : "A Musa não abriu",
        detail: old ? "Feche a janela minimizada chamada \"Muse Web\", na barra de tarefas, e clique em Tentar de novo." : error.message,
        buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true,
      });
      if (buttons[response] === "Sair") return false;
      if (buttons[response] === GO_BACK) await undoLastChange();
    }
  }
}

async function serverDied() {
  if (quitting) return;
  // Pedido de reinício (mudança no programa instalada ou desfeita): sobe de novo sem perguntar.
  if ((await server.exited) !== RESTART) {
    const buttons = ["Abrir de novo", (await previousVersion()) && GO_BACK, "Sair"].filter(Boolean);
    const { response } = await dialog.showMessageBox({
      type: "error", title: "Musa", message: "A Musa parou de repente",
      detail: "As conversas estão salvas.", buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true,
    });
    if (buttons[response] === "Sair") return app.quit();
    if (buttons[response] === GO_BACK) await undoLastChange();
  }
  if (!(await connect())) return app.quit();
  window?.loadURL(server.entrada);
}

// Fora do nível principal: com "await" ali, o Electron nunca ficaria pronto.
async function start() {
  Menu.setApplicationMenu(null);
  guardPermissions();
  session.defaultSession.setSpellCheckerLanguages(["pt-BR", "en-US"]);
  startMenuShortcut();
  if (await connect()) {
    createWindow();
    createTray();
    await window.loadURL(server.entrada).catch(() => {});
    if (!hiddenStart) show();
  } else app.quit();
}

const hiddenStart = process.argv.includes("--oculto"); // abre só perto do relógio (testes)
const wantsQuit = process.argv.includes("--sair"); // pede para o programa aberto encerrar (instalador)

if (!app.requestSingleInstanceLock({ sair: wantsQuit }) || wantsQuit) app.exit(0);
else {
  app.on("second-instance", (_event, _argv, _folder, data) => (data?.sair ? app.quit() : show()));

  // Sair espera o servidor encerrar o Muse direito, em vez de deixar processos soltos.
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", (event) => {
    if (finished || !server) return;
    event.preventDefault();
    server.stop().finally(() => {
      finished = true;
      app.quit();
    });
  });
  app.on("window-all-closed", () => app.quit());

  app.whenReady().then(start);
}
