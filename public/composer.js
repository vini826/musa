// A caixa de mensagem: texto, imagens, voz, comandos com "/", arquivos com "@", fila e sugestão com Tab.
import { $, state, h, icon, api, attempt, banner, menu, store } from "./base.js";
import { registry } from "./extensoes.js";

const PLACEHOLDER = "Descreva uma tarefa ou faça uma pergunta";
const FOLLOW_UP = "Digite / para comandos";
const RUNNING = "Ctrl+Enter para pôr na fila";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGES = 8;
const MAX_RECORDING_MS = 4 * 60_000;
// Há dois ditados. O ao vivo (recursos/voz-ao-vivo.mjs) usa o do próprio Muse do terminal e escreve
// palavra por palavra, com o microfone padrão do Windows. O de reserva grava aqui no navegador:
// `muse voice transcribe` leva quase o tempo do próprio áudio, por isso a fala é cortada em trechos
// curtos, numa pausa, transcritos enquanto a pessoa continua.
const RATE = 16000;
const PAUSE_MS = 400;
const SEGMENT_MIN_MS = 3_000;
const SEGMENT_MAX_MS = 8_000;
const LOUD = 0.06;

let actions; // ações do programa, recebidas em initComposer
let attachments = [];
let skill = null;
let suggestion = "";
let sending = false;
const drafts = new Map();
let shownKey = "new"; // de qual conversa é o rascunho que está na caixa

const input = () => $("input");

// ---------- texto ----------

function grow() {
  const box = input();
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
}

export function insertText(text) {
  const box = input();
  const { selectionStart: start, selectionEnd: end, value } = box;
  const space = start > 0 && !/\s$/.test(value.slice(0, start)) ? " " : "";
  box.setRangeText(`${space}${text}`, start, end, "end");
  box.focus();
  refresh();
}

export function setText(text) {
  input().value = text;
  input().focus();
  refresh();
}

/** Atualiza altura, botões, dica e sugestão. */
export function refresh() {
  const box = input();
  const running = Boolean(state.current?.meta.running);
  const empty = !box.value && !attachments.length && !skill;
  const shown = empty && !running ? suggestion : "";
  box.placeholder = shown || (running ? RUNNING : skill ? "Complemento (opcional)" : state.current ? FOLLOW_UP : PLACEHOLDER);
  $("tab-hint").hidden = !shown;
  $("stop").hidden = !running;
  $("send").hidden = running && empty; // trabalhando, o lugar do enviar vira o quadrado de parar
  $("send").disabled = sending || empty;
  $("send").classList.toggle("busy", sending);
  $("stop").classList.toggle("busy", Boolean(state.current?.stopping));
  $("send").title = running ? "Mandar agora (Enter)" : "Enviar (Enter)";
  grow();
}

// ---------- imagens ----------

const readDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Fotos grandes são reduzidas para caber na mensagem. */
async function prepareImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  let url;
  if (scale === 1 && file.size <= 3 * 1024 * 1024) url = await readDataUrl(file);
  else {
    const canvas = h("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    url = canvas.toDataURL("image/jpeg", 0.88);
  }
  bitmap.close();
  const [, mediaType, data] = /^data:([^;]+);base64,(.*)$/s.exec(url);
  return { url, mediaType, data, name: file.name || "imagem" };
}

async function addFiles(files) {
  const key = shownKey; // se a pessoa trocar de conversa no meio, a imagem vai para onde foi anexada
  const list = () => (key === shownKey ? attachments : drafts.get(key)?.attachments);
  const images = [...files].filter((f) => IMAGE_TYPES.includes(f.type));
  if (images.length < files.length) banner("Só dá para anexar imagens PNG, JPG, GIF ou WebP.");
  for (const file of images) {
    if (list()?.length >= MAX_IMAGES) {
      banner(`Envie no máximo ${MAX_IMAGES} imagens por vez.`);
      break;
    }
    const image = await attempt(() => prepareImage(file));
    if (image) list()?.push(image);
  }
  renderAttachments();
  input().focus();
}

function renderAttachments() {
  const box = $("attachments");
  box.hidden = !attachments.length && !skill;
  box.replaceChildren(...[
    skill && h("span", { class: "skill-chip" }, `/${skill.selector}`,
      h("button", { type: "button", "aria-label": "Tirar a habilidade", onclick: () => setSkill(null) }, icon("x"))),
    ...attachments.map((image) => h("figure", { class: "thumb" },
      h("img", { src: image.url, alt: image.name }),
      h("button", {
        type: "button", "aria-label": `Tirar ${image.name}`,
        onclick: () => {
          attachments = attachments.filter((a) => a !== image);
          renderAttachments();
        },
      }, icon("x")))),
  ].filter(Boolean));
  refresh();
}

function setSkill(value) {
  skill = value;
  renderAttachments();
  input().focus();
}

// ---------- menu de "/" e "@" ----------

let complete = null; // { entries, index, from }
let searchSeq = 0;
let searchTimer;
const skillCache = new Map();

function closeComplete() {
  searchSeq += 1;
  complete = null;
  $("autocomplete").hidden = true;
  input().setAttribute("aria-expanded", "false");
}

function renderComplete() {
  const box = $("autocomplete");
  const commands = complete.kind === "command";
  box.hidden = false;
  box.className = commands ? "commands" : "files";
  input().setAttribute("aria-expanded", "true");
  // Na lista do "/", a explicação vai num cartão ao lado, só a do item realçado.
  const side = h("p", { class: "complete-side", "aria-hidden": "true" });
  const describe = () => {
    const hint = commands && complete.entries[complete.index]?.hint;
    side.textContent = hint || "";
    side.hidden = !hint;
  };
  const items = complete.entries.map((entry, index) => h("button", {
    class: "complete-item", type: "button", role: "option", "aria-selected": String(index === complete.index),
    "aria-description": commands ? entry.hint : undefined,
    onmouseenter: () => {
      complete.index = index;
      items.forEach((item, i) => item.setAttribute("aria-selected", String(i === index)));
      describe();
    },
    onmousedown: (event) => {
      event.preventDefault();
      complete.index = index;
      choose();
    },
  }, h("strong", {}, entry.label), !commands && entry.hint && h("span", {}, entry.hint)));
  describe();
  box.replaceChildren(h("div", { class: "complete-list" }, items.length ? items : h("p", { class: "hint" }, "Nada encontrado")), side);
  items[complete.index]?.scrollIntoView({ block: "nearest" });
}

function choose() {
  const entry = complete?.entries[complete.index];
  if (!entry) return;
  const { from } = complete;
  closeComplete();
  entry.run(from);
}

async function commandEntries(query) {
  const builtIn = actions.commands().map((c) => ({
    name: c.name, label: `/${c.name}`, hint: c.hint,
    run: () => {
      setText("");
      c.run();
    },
  }));
  let skills = [];
  const sessionId = state.current?.sessionId;
  if (sessionId) {
    if (!skillCache.has(sessionId)) {
      const result = await api(`skills?sessionId=${encodeURIComponent(sessionId)}`).catch(() => ({ skills: [] }));
      skillCache.set(sessionId, result.skills);
    }
    skills = skillCache.get(sessionId).map((s) => ({
      name: s.selector, label: `/${s.selector}`, hint: s.description,
      run: () => {
        setText("");
        setSkill(s);
      },
    }));
  }
  const wanted = query.toLowerCase();
  return [...builtIn, ...skills].filter((e) => e.name.toLowerCase().includes(wanted));
}

async function fileEntries(query) {
  const where = state.current
    ? `sessionId=${encodeURIComponent(state.current.sessionId)}`
    : state.draft.project && `project=${encodeURIComponent(state.draft.project)}`;
  if (!where) return [];
  const { files } = await api(`files?${where}&q=${encodeURIComponent(query)}`).catch(() => ({ files: [] }));
  return files.map((file) => ({
    label: file.slice(file.lastIndexOf("/") + 1),
    hint: file,
    run: (from) => {
      const box = input();
      box.setRangeText(`@${file} `, from, box.selectionStart, "end");
      refresh();
    },
  }));
}

function updateComplete() {
  const box = input();
  const before = box.value.slice(0, box.selectionStart);
  const command = /^\/([^\s/]*)$/.exec(before);
  const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!command && !file) return closeComplete();
  const seq = ++searchSeq;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const entries = command ? await commandEntries(command[1]) : await fileEntries(file[1]);
    if (seq !== searchSeq) return;
    complete = { entries, index: 0, kind: command ? "command" : "file", from: command ? 0 : before.length - file[1].length - 1 };
    renderComplete();
  }, command ? 0 : 120);
}

// ---------- sugestão da próxima mensagem ----------

export const suggestionsOn = () => store.get("suggest", "on") === "on";

/** A chave fica nas Configurações (recursos/configuracoes.js). */
export function toggleSuggestions() {
  store.set("suggest", suggestionsOn() ? "off" : "on");
  clearSuggestion();
}

export function clearSuggestion() {
  suggestion = "";
  refresh();
}

export async function suggestNext() {
  const sessionId = state.current?.sessionId;
  if (!sessionId || !suggestionsOn() || input().value || attachments.length) return;
  const result = await api("session/suggest", { sessionId }).catch(() => null);
  if (!result?.text || state.current?.sessionId !== sessionId || state.current.meta.running) return;
  suggestion = result.text;
  refresh();
}

// ---------- voz ----------

/** Só escolhe QUAL microfone (a escolha é feita em recursos/acabamento.js). Se ele foi desligado, usa o padrão. */
async function openMicrophone(audio) {
  const deviceId = store.get("mic", "");
  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
    } catch (error) {
      if (error.name === "NotAllowedError") throw error;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio });
}

let recording = null;
let starting = false; // esperando a permissão do microfone
let transcribing = false;

function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

async function samplesOf(blob) {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return (await offline.startRendering()).getChannelData(0);
  } finally {
    context.close();
  }
}

const transcribe = async (samples) => samples.length < RATE / 4 ? "" : // menos de 1/4 de segundo não tem fala
  (await api("voice", undefined, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: encodeWav(samples, RATE) })).text;

const recorded = (current) => samplesOf(new Blob(current.chunks, { type: current.recorder.mimeType }));

function showHeard(text) {
  const box = $("rec-text");
  box.textContent = text;
  box.scrollTop = box.scrollHeight;
}

const heard = (current) => [...current.parts.map((p) => p.text), current.interim].filter(Boolean).join(" ");
const show = (current) => recording === current && showHeard(heard(current));
const sampleAt = (current, time) => Math.round(((time - current.started) / 1000) * RATE);

/** O ponto mais silencioso perto do corte, para não partir uma palavra ao meio. */
function quietest(samples, from, to) {
  const size = RATE / 10;
  let best = to;
  let least = Infinity;
  for (let at = Math.max(0, from); at + size <= to; at += size / 2) {
    let energy = 0;
    for (let i = at; i < at + size; i += 1) energy += samples[i] * samples[i];
    if (energy < least) [least, best] = [energy, at + size / 2];
  }
  return best;
}

/** Fecha o trecho atual e manda transcrever. Os cortes são calculados em ordem; as transcrições correm juntas. */
function closeSegment(current, at) {
  const part = { text: current.interim, samples: null, job: null };
  current.parts.push(part);
  current.interim = "";
  current.segmentStart = at;
  current.cuts = current.cuts.then(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600)); // o pedaço com o corte ainda está chegando
    const all = await recorded(current);
    const end = quietest(all, sampleAt(current, at) - RATE, Math.min(all.length, sampleAt(current, at)));
    part.samples = all.slice(current.from, end);
    current.from = end;
    part.job = transcribe(part.samples).then((text) => {
      part.text = text;
      part.samples = null;
      show(current);
    }).catch(() => {}); // tenta de novo quando a gravação terminar
  }).catch(() => {});
}

/** Marca onde o trecho atual termina: numa pausa, ou no tamanho máximo. */
function markPause(current, now) {
  const age = now - current.segmentStart;
  const paused = current.loudAt > current.segmentStart && now - current.loudAt > PAUSE_MS;
  if (age > SEGMENT_MAX_MS || (age > SEGMENT_MIN_MS && paused)) closeSegment(current, now);
}

/** Entre um corte e outro, mostra o que já dá para entender do trecho que está sendo falado. */
async function preview(current) {
  let asked = 0;
  while (recording === current) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (recording !== current) return;
    const now = Date.now();
    const start = current.segmentStart;
    // Microfone baixo pode nunca passar do limite de volume: aí não dá para saber do silêncio, então pede.
    const quiet = current.loudAt > 0 && (current.loudAt < start || current.loudAt < asked - 500);
    if (now - start < 1500 || quiet) continue;
    asked = now;
    try {
      await current.cuts;
      const all = await recorded(current);
      const text = await transcribe(all.slice(current.from));
      if (recording !== current) return;
      if (current.segmentStart !== start) continue; // o trecho fechou enquanto isso
      current.interim = text;
      show(current);
    } catch {
      // a prévia pode falhar; o texto final é montado quando a gravação termina
    }
  }
}

/** Junta os trechos já transcritos com o que falta. */
async function finalText(current) {
  await current.cuts;
  // Só silêncio depois do último corte: nem pede.
  const silent = current.parts.length && current.loudAt > 0 && current.loudAt < current.segmentStart && !document.hidden;
  const tail = silent ? "" : transcribe((await recorded(current)).slice(current.from));
  const texts = await Promise.all(current.parts.map(async (part) => {
    await part.job;
    return part.samples ? transcribe(part.samples) : part.text;
  }));
  return [...texts, await tail].filter(Boolean).join(" ");
}

const REC_HINTS = { starting: "Preparando o microfone…", busy: "Transcrevendo…" };

function showRecording(mode) {
  $("recording").hidden = !mode;
  $("recording").classList.toggle("busy", mode === "busy" || mode === "starting");
  $("rec-hint").textContent = REC_HINTS[mode] ?? "Clique no microfone para terminar · Esc cancela";
  if (!mode) showHeard("");
  $("mic").setAttribute("aria-pressed", String(mode === "on"));
}

/** Põe o que foi ditado na caixa, ou no rascunho da conversa de onde a pessoa falou. */
function deliver(text, sessionKey) {
  if (sessionKey === shownKey) return insertText(text);
  const draft = drafts.get(sessionKey) ?? { text: "", attachments: [], skill: null };
  drafts.set(sessionKey, { ...draft, text: `${draft.text} ${text}`.trim() });
}

const clock = (started) => {
  const seconds = Math.floor((Date.now() - started) / 1000);
  $("rec-time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const nothingHeard = () => banner("Não entendi nada no áudio. Tente falar mais perto do microfone.");

// ---------- ditado ao vivo ----------

let liveAvailable = null; // ainda não perguntou ao servidor
let liveFailures = 0;
let cancelStart = false; // Esc enquanto o microfone ainda estava abrindo

async function hasLive() {
  if (store.get("mic", "") || liveFailures > 1) return false; // o ao vivo só usa o microfone padrão
  liveAvailable ??= await api("voz-ao-vivo/estado").then((r) => r.disponivel, () => false);
  return liveAvailable;
}

/** Deixa o Muse do ditado aberto antes do clique, para começar a ouvir mais depressa. */
let warmedAt = 0;
async function warmVoice() {
  if (recording || starting || Date.now() - warmedAt < 60_000 || !(await hasLive())) return;
  warmedAt = Date.now();
  api("voz-ao-vivo/preparar", {}).catch(() => {});
}

/** Barrinha de volume. É só enfeite: se o navegador não liberar o microfone, o ditado segue. */
async function levelMeter(current) {
  let stream;
  try {
    stream = await openMicrophone({ channelCount: 1 });
  } catch {
    return;
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(stream).connect(analyser);
  const wave = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    if (recording !== current) {
      clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      return context.close();
    }
    analyser.getByteTimeDomainData(wave);
    const peak = wave.reduce((max, v) => Math.max(max, Math.abs(v - 128)), 0) / 128;
    $("rec-level").style.transform = `scaleX(${Math.max(0.03, Math.min(1, peak * 1.8))})`;
  }, 100);
}

/** Devolve false quando não deu, para usar o ditado em trechos. */
async function startLive() {
  starting = true;
  banner();
  showRecording("starting");
  let id;
  try {
    ({ id } = await api("voz-ao-vivo/iniciar", {}));
  } catch {
    liveFailures += 1;
    showRecording(null);
    starting = false;
    return cancelStart;
  }
  starting = false;
  if (cancelStart) {
    showRecording(null);
    api("voz-ao-vivo/cancelar", { id }).catch(() => {});
    return true;
  }
  liveFailures = 0;
  const current = { live: true, id, sessionKey: shownKey, started: Date.now(), text: "" };
  recording = current;
  $("rec-level").style.transform = "scaleX(0.03)";
  $("rec-time").textContent = "0:00";
  showRecording("on");
  let ticks = 0;
  current.timer = setInterval(() => {
    clock(current.started);
    if ((ticks += 1) % 4 === 0) api("voz-ao-vivo/pulso", { id }).catch(() => {});
    if (Date.now() - current.started > MAX_RECORDING_MS) stopRecording();
  }, 500);
  levelMeter(current);
  return true;
}

async function endLive(current, cancel) {
  clearInterval(current.timer);
  if (cancel) {
    showRecording(null);
    return api("voz-ao-vivo/cancelar", { id: current.id }).catch(() => {});
  }
  transcribing = true;
  showRecording("busy");
  showHeard(current.text);
  const result = await attempt(() => api("voz-ao-vivo/parar", { id: current.id }));
  transcribing = false;
  showRecording(null);
  const text = result?.texto || current.text;
  if (text) deliver(text, current.sessionKey);
  else if (result) nothingHeard();
}

/** O servidor avisa cada vez que o Muse escreve mais um pouco, ou quando ele para sozinho. */
function onHeard({ type, id, texto, erro }) {
  const current = recording;
  if (!current?.live || current.id !== id) return;
  current.text = texto;
  showHeard(texto);
  if (type !== "voz-ao-vivo:fim") return;
  recording = null;
  clearInterval(current.timer);
  showRecording(null);
  if (texto) deliver(texto, current.sessionKey);
  if (erro) banner(`O ditado parou: ${erro}`);
}

async function startRecording() {
  if (await hasLive() && await startLive()) return;
  let stream;
  starting = true;
  try {
    stream = await openMicrophone({ channelCount: 1, echoCancellation: true, noiseSuppression: true });
  } catch {
    return banner("Não consegui usar o microfone. Libere o acesso no navegador e confira se há um microfone ligado.");
  } finally {
    starting = false;
  }
  if (cancelStart) return stream.getTracks().forEach((track) => track.stop());
  banner();
  const recorder = new MediaRecorder(stream);
  const meter = new AudioContext();
  const analyser = meter.createAnalyser();
  meter.createMediaStreamSource(stream).connect(analyser);
  const wave = new Uint8Array(analyser.fftSize);
  const started = Date.now();
  const current = {
    recorder, cancelled: false, sessionKey: shownKey,
    started, chunks: [], parts: [], interim: "", from: 0, segmentStart: started, loudAt: 0, cuts: Promise.resolve(),
  };

  let meterTimer;
  const draw = () => {
    if (recording !== current) return clearInterval(meterTimer);
    analyser.getByteTimeDomainData(wave);
    const peak = wave.reduce((max, v) => Math.max(max, Math.abs(v - 128)), 0) / 128;
    if (peak > LOUD) current.loudAt = Date.now();
    markPause(current, Date.now());
    $("rec-level").style.transform = `scaleX(${Math.max(0.03, Math.min(1, peak * 1.8))})`;
    clock(started);
    if (Date.now() - started > MAX_RECORDING_MS) stopRecording();
  };

  recorder.ondataavailable = (event) => current.chunks.push(event.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach((track) => track.stop());
    meter.close();
    if (current.cancelled) return showRecording(null);
    transcribing = true;
    showRecording("busy");
    const result = await attempt(() => finalText(current));
    transcribing = false;
    showRecording(null);
    const text = result ?? heard(current); // se o fim falhar, fica o que já tinha aparecido
    if (!text) return result === "" ? nothingHeard() : undefined;
    // Se a pessoa trocou de conversa enquanto transcrevia, o texto vai para o rascunho de onde ela falou.
    deliver(text, current.sessionKey);
  };

  recording = current;
  recorder.start(500); // pedaços a cada meio segundo, para a prévia
  showRecording("on");
  // Por relógio, e não por quadro de tela: a prévia continua com a janela em segundo plano.
  meterTimer = setInterval(draw, 100);
  preview(current);
}

function stopRecording({ cancel = false } = {}) {
  if (!recording) return false;
  const current = recording;
  recording = null;
  if (current.live) endLive(current, cancel);
  else {
    current.cancelled = cancel;
    current.recorder.stop();
  }
  return true;
}

export function toggleVoice() {
  if (recording) stopRecording();
  else if (!transcribing && !starting) {
    starting = true; // um segundo clique enquanto pergunta ao servidor não abre outra gravação
    cancelStart = false;
    startRecording().finally(() => { starting = false; });
  }
}

// ---------- envio e rascunhos ----------

export function saveDraft() {
  drafts.set(shownKey, { text: input().value, attachments, skill });
}

/** Mostra o rascunho da conversa atual (ou da que está abrindo). Salve o anterior antes. */
export function loadDraft() {
  shownKey = state.current?.sessionId ?? state.opening ?? "new";
  const draft = drafts.get(shownKey);
  input().value = draft?.text ?? "";
  attachments = draft?.attachments ?? [];
  skill = draft?.skill ?? null;
  suggestion = "";
  closeComplete();
  renderAttachments();
}

/** Devolve à caixa uma mensagem tirada da fila, sem apagar o que já estava sendo escrito. */
export function restore(sessionId, message) {
  const images = message.images.map(({ mediaType, data }) => ({ url: `data:${mediaType};base64,${data}`, mediaType, data, name: "imagem" }));
  giveBack(sessionId, { text: message.text, attachments: images, skill: message.skill ? { selector: message.skill } : null });
}

function giveBack(key, back) {
  const here = shownKey === key;
  const draft = here ? { text: input().value, attachments, skill }
    : drafts.get(key) ?? { text: "", attachments: [], skill: null };
  const merged = {
    text: [back.text, draft.text].filter(Boolean).join("\n"),
    attachments: [...back.attachments, ...draft.attachments],
    skill: draft.skill ?? back.skill,
  };
  if (!here) return drafts.set(key, merged);
  ({ attachments, skill } = merged);
  input().value = merged.text;
  input().focus();
  renderAttachments();
}

async function submit(when) {
  const text = input().value.trim();
  if ((!text && !attachments.length && !skill) || sending || state.opening) return;
  const sent = { text, attachments: [...attachments], skill };
  const fromKey = shownKey;
  sending = true;
  // A caixa esvazia no mesmo instante; se o envio falhar, o texto volta para ela.
  input().value = "";
  attachments = [];
  skill = null;
  suggestion = "";
  closeComplete();
  renderAttachments();
  const ok = await actions.send({
    text,
    images: sent.attachments.map(({ mediaType, data }) => ({ mediaType, data })),
    skill: sent.skill?.selector,
    when,
  });
  sending = false;
  // A conversa nova acabou de ganhar um id: o que está na caixa passa a ser dela.
  if (!ok) giveBack(fromKey, sent);
  else if (fromKey === "new" && shownKey === "new" && state.current) shownKey = state.current.sessionId;
  refresh();
}

function onKeydown(event) {
  if (event.isComposing) return;
  if (complete) {
    const { length } = complete.entries;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (length) complete.index = (complete.index + (event.key === "ArrowDown" ? 1 : length - 1)) % length;
      return renderComplete();
    }
    if ((event.key === "Enter" || event.key === "Tab") && length) {
      event.preventDefault();
      return choose();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return closeComplete();
    }
  }
  const shown = !$("tab-hint").hidden;
  if (shown && !event.shiftKey && (event.key === "Tab" || event.key === "ArrowRight")) {
    event.preventDefault();
    return setText(suggestion);
  }
  if (event.key === "Backspace" && skill && !input().value) {
    event.preventDefault();
    return setSkill(null);
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submit(event.ctrlKey || event.metaKey ? "queue" : "now");
  }
}

function plusMenu() {
  menu($("plus"), [
    { label: "Adicionar imagens", hint: "Também dá para colar ou arrastar", run: () => $("file").click() },
    { label: "Citar um arquivo", keys: "@", run: () => { insertText("@"); updateComplete(); } },
    { label: "Comandos de barra", keys: "/", run: () => { setText("/"); updateComplete(); } },
    { label: "Adicionar pasta…", run: actions.pickFolder },
    "-",
    ...registry.plus.map((entry) => (typeof entry === "function" ? entry() : entry)),
    { label: "Modo de permissão", keys: "Ctrl Shift M", run: actions.modeMenu },
  ]);
}

/** Devolve true se o Esc foi usado aqui. */
export function escape() {
  if (stopRecording({ cancel: true })) return true;
  if (starting) return (cancelStart = true);
  if (complete) {
    closeComplete();
    return true;
  }
  return false;
}

export function initComposer(hooks) {
  actions = hooks;
  const box = input();
  box.addEventListener("input", () => {
    refresh();
    updateComplete();
  });
  box.addEventListener("click", updateComplete);
  // Painel aberto ou arrastado muda a largura: a altura da caixa é refeita.
  let width = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    requestAnimationFrame(grow);
  }).observe(box);
  box.addEventListener("blur", () => setTimeout(closeComplete, 150));
  box.addEventListener("keydown", onKeydown);
  box.addEventListener("paste", (event) => {
    const files = [...event.clipboardData.files];
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  });
  $("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    submit("now");
  });
  $("plus").addEventListener("click", plusMenu);
  $("mic").addEventListener("click", toggleVoice);
  $("mic").addEventListener("pointerenter", warmVoice);
  for (const type of ["voz-ao-vivo:texto", "voz-ao-vivo:fim"]) {
    registry.events.set(type, [...(registry.events.get(type) ?? []), onHeard]);
  }
  $("file").addEventListener("change", () => {
    addFiles($("file").files);
    $("file").value = "";
  });

  const hasFiles = (event) => event.dataTransfer?.types.includes("Files");
  let leaveTimer;
  document.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    clearTimeout(leaveTimer);
    $("drop").hidden = false;
  });
  document.addEventListener("dragleave", () => {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => { $("drop").hidden = true; }, 100);
  });
  document.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    $("drop").hidden = true;
    addFiles(event.dataTransfer.files);
  });
}
