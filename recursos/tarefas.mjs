// Tarefas em segundo plano e subagentes da conversa aberta, e as rotinas (pedidos agendados).
// As rotinas só rodam com o Muse Web aberto e nunca em "Ignorar permissões".
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setPref } from "../projects.mjs";

const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;
const PERDIDA_DEPOIS = 7 * DIA; // mais atrasada que isso, uma rotina de uma vez só não roda mais
const ATRASO = 2 * MINUTO; // acima disso a execução conta como atrasada
const PERTO = 30 * MINUTO; // atrasada e com a próxima tão perto: espera a próxima
const ENTRE_DISPAROS = MINUTO; // várias atrasadas saem uma de cada vez
const MAX_ROTINAS = 50;
const MODOS = ["promptUnmatched", "denyUnmatched"]; // nunca "allowAll"
const TIPOS = ["uma", "diario", "semanal", "horas"];

// ---------- horários ----------

function horario(dia, hora) {
  const [h, m] = hora.split(":").map(Number);
  const data = new Date(dia);
  data.setHours(h, m, 0, 0);
  return data.getTime();
}

function dataLocal(data, hora) {
  const [a, m, d] = data.split("-").map(Number);
  return horario(new Date(a, m - 1, d, 12).getTime(), hora);
}

/** O primeiro horário depois de `apos` (ms), ou null se não houver mais. */
export function proximaExecucao(quando, apos) {
  if (quando.tipo === "horas") return apos + quando.cada * 60 * MINUTO;
  if (quando.tipo === "uma") {
    const t = dataLocal(quando.data, quando.hora);
    return t > apos ? t : null;
  }
  const dia = new Date(apos);
  dia.setHours(12, 0, 0, 0); // meio-dia: somar um dia nunca pula nem repete por causa de horário de verão
  for (let i = 0; i <= 8; i += 1) {
    const t = horario(dia.getTime(), quando.hora);
    if (t > apos && (quando.tipo === "diario" || quando.dias.includes(dia.getDay()))) return t;
    dia.setDate(dia.getDate() + 1);
  }
  return null;
}

/** O horário seguinte a um que venceu. Os que passaram no meio são juntados num só. */
function avancar(quando, vencida, agora) {
  if (quando.tipo !== "horas") return proximaExecucao(quando, agora);
  const passo = quando.cada * 60 * MINUTO;
  return vencida + (Math.floor((agora - vencida) / passo) + 1) * passo;
}

/** Confere o que veio do navegador. Lança `Erro` com a frase para a pessoa. */
export function validar(body, Erro = Error) {
  const falha = (frase) => {
    throw new Erro(frase, 400);
  };
  const texto = (valor) => (typeof valor === "string" ? valor.trim() : "");
  const nome = texto(body?.nome).slice(0, 80);
  const pedido = texto(body?.pedido);
  if (!nome) falha("Dê um nome à rotina.");
  if (!pedido) falha("Escreva o que o Muse deve fazer.");
  if (pedido.length > 20_000) falha("O pedido está grande demais (limite de 20 mil letras).");
  if (typeof body.project !== "string" || !body.project) falha("Escolha o projeto.");
  if (!MODOS.includes(body.modo)) falha("Escolha se ele pergunta ou recusa os comandos sem regra.");
  const q = body.quando ?? {};
  if (!TIPOS.includes(q.tipo)) falha("Escolha quando a rotina roda.");
  const quando = { tipo: q.tipo };
  if (q.tipo === "horas") {
    quando.cada = Number(q.cada);
    if (!Number.isInteger(quando.cada) || quando.cada < 1 || quando.cada > 168) falha("O intervalo vai de 1 a 168 horas.");
  } else {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(q.hora ?? "")) falha("Informe o horário.");
    quando.hora = q.hora;
  }
  if (q.tipo === "uma") {
    const partes = /^(\d{4})-(\d\d)-(\d\d)$/.exec(q.data ?? "");
    const data = partes && new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
    if (!data || data.getDate() !== Number(partes[3]) || data.getMonth() !== Number(partes[2]) - 1) falha("Informe o dia.");
    quando.data = q.data;
  }
  if (q.tipo === "semanal") {
    const dias = Array.isArray(q.dias) ? [...new Set(q.dias)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    if (!dias.length) falha("Marque pelo menos um dia da semana.");
    quando.dias = dias.sort((a, b) => a - b);
  }
  return { nome, pedido, project: body.project, modo: body.modo, quando };
}

// ---------- o recurso ----------

export default async function tarefas(context, opcoes = {}) {
  const { agora = Date.now, automatico = true, nomear = setPref } = opcoes;
  const { hub, UserError } = context;
  const arquivo = path.join(context.data, "rotinas.json");
  const trava = path.join(context.data, "rotinas.lock");
  const inicios = new Map(); // itemId -> quando vimos começar
  const acompanhadas = new Set(); // conversas de rotina com o trabalho em andamento
  const iniciando = new Set(); // ids de rotina sendo abertos agora
  const avisos = new Map(); // sessionId -> timer
  let ultimoDisparo = 0;
  let conferindo = false;
  let fila = Promise.resolve();

  // ----- arquivo das rotinas -----

  async function ler() {
    try {
      const dados = JSON.parse(await readFile(arquivo, "utf8"));
      if (Array.isArray(dados.rotinas)) return dados;
    } catch (error) {
      if (error.code === "ENOENT") return { rotinas: [] };
    }
    throw new UserError(`Não consegui ler as rotinas em ${arquivo}. Corrija ou apague o arquivo.`, 500);
  }

  /** Uma mudança de cada vez, gravada num arquivo à parte e trocada de lugar para não corromper. */
  function mudar(trabalho) {
    const vez = fila.then(async () => {
      const dados = await ler();
      const antes = JSON.stringify(dados);
      const resultado = await trabalho(dados);
      if (JSON.stringify(dados) !== antes) {
        await mkdir(context.data, { recursive: true });
        await writeFile(`${arquivo}.tmp`, JSON.stringify(dados, null, 2));
        await rename(`${arquivo}.tmp`, arquivo);
      }
      return resultado;
    });
    fila = vez.catch(() => {});
    return vez;
  }

  const achar = (dados, id) => {
    const rotina = dados.rotinas.find((r) => r.id === id);
    if (!rotina) throw new UserError("Esta rotina não existe mais.", 404);
    return rotina;
  };

  const avisarRotinas = () => context.emit({ type: "tarefas:rotinas" });

  async function marcar(id, ultima) {
    await mudar((dados) => {
      const rotina = dados.rotinas.find((r) => r.id === id);
      if (rotina) rotina.ultima = ultima;
    });
    avisarRotinas();
  }

  // ----- execução -----

  /** Como está a última execução agora (o arquivo guarda só o começo e o fim). */
  function ultimaDe(rotina) {
    const ultima = rotina.ultima;
    if (!ultima?.sessionId) return ultima ?? null;
    let meta = null;
    try {
      meta = hub.view(ultima.sessionId).meta;
    } catch {
      // a conversa não está aberta neste programa
    }
    if (meta && (meta.approvals.length || meta.questions.length)) return { ...ultima, situacao: "esperando" };
    if (ultima.situacao === "rodando" && !meta) return { ...ultima, situacao: "interrompida" };
    return ultima;
  }

  const ocupada = (rotina) => iniciando.has(rotina.id) || ["rodando", "esperando"].includes(ultimaDe(rotina)?.situacao);

  async function executar(rotina, atrasada) {
    const em = agora();
    let sessionId;
    iniciando.add(rotina.id);
    try {
      // A pasta precisa continuar na lista de projetos.
      const raiz = await context.rootFor(new URLSearchParams({ project: rotina.project }));
      const workspaceRoot = await realpath(raiz);
      // Mesmo que o arquivo tenha sido editado à mão, uma rotina nunca ignora permissões.
      const approvalMode = rotina.modo === "denyUnmatched" ? "denyUnmatched" : "promptUnmatched";
      ({ sessionId } = await hub.start({ workspaceRoot, approvalMode }));
      acompanhadas.add(sessionId);
      await marcar(rotina.id, { em, sessionId, situacao: "rodando", atrasada });
      await Promise.resolve(nomear(sessionId, { name: `Rotina: ${rotina.nome}` })).catch(() => {});
      context.emit({ type: "sessions" }); // a barra lateral já mostra a conversa com o nome
      await hub.send(sessionId, { text: rotina.pedido });
    } catch (error) {
      acompanhadas.delete(sessionId);
      await marcar(rotina.id, { em, sessionId, situacao: "falhou", atrasada, mensagem: hub.explain(error) });
    } finally {
      iniciando.delete(rotina.id);
      context.emit({ type: "sessions" });
      avisarRotinas();
    }
    return { sessionId };
  }

  /** Só um Muse Web por pasta de dados dispara rotinas, para nada rodar em dobro. */
  async function possoDisparar() {
    try {
      const dono = JSON.parse(await readFile(trava, "utf8"));
      if (dono.pid !== process.pid && Math.abs(agora() - dono.em) < 2 * MINUTO) {
        process.kill(dono.pid, 0); // lança se esse programa já fechou
        return false;
      }
    } catch {
      // sem trava, ilegível ou de um programa que já fechou
    }
    await mkdir(context.data, { recursive: true });
    await writeFile(trava, JSON.stringify({ pid: process.pid, em: agora() }));
    return JSON.parse(await readFile(trava, "utf8")).pid === process.pid;
  }

  /** Dispara no máximo uma rotina vencida. */
  async function tick() {
    if (conferindo) return;
    conferindo = true;
    try {
      if (!(await possoDisparar())) return;
      const momento = agora();
      if (momento - ultimoDisparo < ENTRE_DISPAROS) return;
      let mudou = false;
      const escolhida = await mudar((dados) => {
        const vencidas = dados.rotinas
          .filter((r) => r.ligada && r.proxima && r.proxima <= momento)
          .sort((a, b) => a.proxima - b.proxima);
        for (const rotina of vencidas) {
          const atraso = momento - rotina.proxima;
          if (rotina.quando.tipo === "uma" && atraso > PERDIDA_DEPOIS) {
            Object.assign(rotina, { ligada: false, proxima: null, ultima: { em: momento, situacao: "perdida" } });
            mudou = true;
            continue;
          }
          const seguinte = avancar(rotina.quando, rotina.proxima, momento);
          if (ocupada(rotina)) {
            // A de uma vez só espera a anterior acabar; as repetidas pulam esta vez.
            if (seguinte) {
              Object.assign(rotina, { proxima: seguinte, pulada: momento });
              mudou = true;
            }
            continue;
          }
          mudou = true;
          if (atraso > ATRASO && seguinte && seguinte - momento <= PERTO) {
            rotina.proxima = seguinte;
            continue;
          }
          // O próximo horário é gravado antes de rodar: fechar o programa no meio não repete esta vez.
          rotina.proxima = seguinte;
          if (!seguinte) rotina.ligada = false;
          delete rotina.pulada;
          return { rotina: structuredClone(rotina), atrasada: atraso > ATRASO };
        }
        return null;
      });
      if (escolhida) {
        ultimoDisparo = momento;
        await executar(escolhida.rotina, escolhida.atrasada);
      } else if (mudou) avisarRotinas();
    } catch (error) {
      console.error("Rotinas:", error.message);
    } finally {
      conferindo = false;
    }
  }

  // ----- avisos do Muse -----

  function avisarTarefas(sessionId) {
    if (avisos.has(sessionId)) return;
    avisos.set(sessionId, setTimeout(() => {
      avisos.delete(sessionId);
      context.emit({ type: "tarefas:mudou", sessionId });
    }, 300));
  }

  function fimDaRotina(sessionId, method, params) {
    if (method === "approval/requested" || method === "userInput/requested") return avisarRotinas();
    if (method !== "turn/completed" && method !== "turn/foregroundCompleted") return;
    const terminal = method === "turn/completed" ? params.terminal : "completed";
    const situacao = terminal === "completed" ? "terminou" : terminal === "failed" ? "falhou" : "parada";
    mudar((dados) => {
      const ultima = dados.rotinas.find((r) => r.ultima?.sessionId === sessionId)?.ultima;
      if (ultima?.situacao !== "rodando") return;
      ultima.situacao = situacao;
      if (situacao === "falhou") ultima.mensagem = params.error?.message ?? "A resposta falhou.";
    }).then(() => {
      acompanhadas.delete(sessionId);
      avisarRotinas();
    }).catch((error) => console.error("Rotinas:", error.message));
  }

  hub.observe(({ sessionId, method, params }) => {
    if (!sessionId) return;
    if (acompanhadas.has(sessionId)) fimDaRotina(sessionId, method, params);
    const item = params?.item;
    if (method === "item/started" && item && ["toolCall", "subagent", "workflow"].includes(item.kind)) {
      if (!inicios.has(item.itemId)) inicios.set(item.itemId, Date.parse(item.recordedAt) || agora());
      if (inicios.size > 2000) inicios.delete(inicios.keys().next().value);
    }
    if (item && ["toolCall", "subagent", "workflow", "backgroundTerminalCompletion"].includes(item.kind)) avisarTarefas(sessionId);
    else if (method === "turn/completed") avisarTarefas(sessionId);
  });

  // ----- tarefas da conversa -----

  const argumentos = (texto) => {
    try {
      return JSON.parse(texto) ?? {};
    } catch {
      return {};
    }
  };

  async function lista(sessionId) {
    const session = hub.session(sessionId);
    const client = await hub.client();
    const [vivas, equipe] = await Promise.allSettled([
      session.listTasks(),
      client.request("subagent/list", { sessionId }),
    ]);
    const itens = new Map();
    for (const item of session.opening?.result.history?.items ?? []) itens.set(item.itemId, item);
    for (const item of session.fold.items.list()) itens.set(item.itemId, item);
    const todos = [...itens.values()];
    const porChamada = new Map(todos.filter((i) => i.kind === "toolCall" && i.callId).map((i) => [i.callId, i]));
    const fluxos = todos.filter((i) => i.kind === "workflow");
    const ajudantes = new Map(fluxos.flatMap((f) => (f.children ?? []).map((c) => [c.childId, c])));
    const conversas = new Map(todos.filter((i) => i.kind === "subagent" && i.subagentId).map((i) => [i.subagentId, i]));
    const desde = (item) => (item ? inicios.get(item.itemId) ?? (Date.parse(item.recordedAt) || null) : null);

    const comandos = (vivas.value?.tasks ?? [])
      .filter((t) => t.status === "inProgress" && (t.kind === "tool" || t.kind?.startsWith("tool.") || t.command))
      .map((t) => {
        const item = itens.get(t.taskId);
        return {
          id: t.taskId,
          titulo: item?.bashTitle ?? item?.displayLabel ?? null,
          comando: t.command ?? argumentos(item?.args).command ?? null,
          ferramenta: t.tool ?? item?.tool ?? null,
          segundoPlano: t.executionMode !== "foreground",
          inicio: Date.parse(t.startedAt) || desde(item),
        };
      });

    const subagentes = (equipe.value?.subagents ?? []).map((s) => {
      const item = conversas.get(s.subagentId);
      const encerrado = s.resultReady || s.controlStatus === "resultReady" || s.controlStatus === "closed";
      const motivo = s.terminalReason ?? item?.result?.errorKind ?? null;
      let estado = "rodando";
      if (encerrado) estado = !motivo ? "terminou" : /cancel|stop|interrupt/i.test(motivo) ? "parado" : "falhou";
      else if (s.controlStatus === "accepted" || s.controlStatus === "starting") estado = "comecando";
      else if (s.controlStatus === "closing") estado = "encerrando";
      else if (s.controlStatus === "recoveryPending" || s.controlStatus === "manualReconciliation") estado = "atencao";
      return {
        id: s.subagentId,
        // "workflow-agent" é o nome genérico que o Muse dá; não diz nada à pessoa.
        nome: ajudantes.get(s.subagentId)?.label
          ?? [s.name, s.role].find((n) => n && !/^(workflow-)?(sub)?agent$/i.test(n)) ?? "Subagente",
        objetivo: s.objective ?? item?.objective ?? "",
        estado,
        podeParar: estado === "rodando" || estado === "comecando",
        inicio: desde(item),
        duracaoMs: s.durationMs ?? item?.durationMs ?? null,
        resultado: String(item?.result?.text || item?.result?.summary || "").slice(0, 8000),
      };
    });

    const terminadas = [];
    const jaListadas = new Set();
    for (const item of todos) {
      if (item.kind === "backgroundTerminalCompletion" && item.backgroundTerminalCompletion) {
        const fim = item.backgroundTerminalCompletion;
        const chamada = porChamada.get(fim.toolCallId);
        if (chamada) jaListadas.add(chamada.itemId);
        terminadas.push({
          id: item.itemId,
          titulo: fim.command,
          comando: argumentos(chamada?.args).command ?? null,
          situacao: fim.terminalStatus,
          saida: String(fim.output ?? "").slice(-4000),
          em: Date.parse(item.recordedAt) || null,
        });
      } else if (item.kind === "workflow" && item.status !== "inProgress") {
        terminadas.push({
          id: item.itemId, titulo: item.entryId ?? "Fluxo de trabalho", comando: null, situacao: item.status, saida: "",
          fluxo: true, em: Date.parse(item.recordedAt) || null,
        });
      }
    }
    for (const item of todos) {
      if (item.kind !== "toolCall" || !item.background || item.status === "inProgress" || jaListadas.has(item.itemId)) continue;
      terminadas.push({
        id: item.itemId,
        titulo: item.bashTitle ?? item.tool,
        comando: argumentos(item.args).command ?? null,
        situacao: item.status,
        saida: String(item.visibleOutput ?? "").slice(-4000),
        em: Date.parse(item.recordedAt) || null,
      });
    }

    const falhas = [vivas.status === "rejected" && "os comandos", equipe.status === "rejected" && "os subagentes"].filter(Boolean);
    return {
      comandos,
      fluxos: fluxos.filter((f) => f.status === "inProgress").map((f) => ({
        id: f.workflowRunId,
        nome: f.entryId ?? "Fluxo de trabalho",
        ajudantes: f.children?.length ?? 0,
        inicio: desde(f),
        podeParar: f.stopAvailable !== false,
      })),
      subagentes,
      terminadas: terminadas.sort((a, b) => (b.em ?? 0) - (a.em ?? 0)).slice(0, 20),
      aviso: falhas.length ? `O Muse não informou ${falhas.join(" e ")} agora.` : null,
    };
  }

  const exigir = (valor) => {
    if (typeof valor !== "string" || !valor) throw new UserError("Tarefa inválida.");
    return valor;
  };

  // ----- rotas -----

  async function salvar(body) {
    const dadosNovos = validar(body, UserError);
    // Só projetos da lista.
    await context.rootFor(new URLSearchParams({ project: dadosNovos.project }));
    const proxima = proximaExecucao(dadosNovos.quando, agora());
    const passou = () => new UserError("Esse dia e horário já passaram. Escolha um no futuro.");
    const id = await mudar((dados) => {
      if (body.id) {
        const rotina = achar(dados, body.id);
        // Mudar só o nome ou o pedido não mexe no relógio.
        const mesmoHorario = JSON.stringify(rotina.quando) === JSON.stringify(dadosNovos.quando);
        Object.assign(rotina, dadosNovos);
        if (mesmoHorario) return rotina.id;
        if (!proxima) throw passou();
        if (rotina.quando.tipo === "uma") rotina.ligada = true;
        rotina.proxima = rotina.ligada ? proxima : null;
        delete rotina.pulada;
        return rotina.id;
      }
      if (!proxima) throw passou();
      if (dados.rotinas.length >= MAX_ROTINAS) throw new UserError(`Dá para ter no máximo ${MAX_ROTINAS} rotinas.`);
      const rotina = { id: randomUUID(), ...dadosNovos, ligada: true, proxima, criada: agora(), ultima: null };
      dados.rotinas.push(rotina);
      return rotina.id;
    });
    avisarRotinas();
    return { id };
  }

  const routes = {
    "GET /api/tarefas/lista": (_, query) => lista(query.get("sessionId")),
    "POST /api/tarefas/parar": async ({ sessionId, taskId }) => {
      hub.session(sessionId);
      const client = await hub.client();
      await client.command("task/stop", { sessionId, taskId: exigir(taskId) });
      return {};
    },
    "POST /api/tarefas/parar-subagente": async ({ sessionId, subagentId }) => {
      await hub.session(sessionId).stopSubagent(exigir(subagentId), { reason: "Parado pela pessoa na Musa" });
      return {};
    },
    "POST /api/tarefas/parar-fluxo": async ({ sessionId, workflowRunId }) => {
      hub.session(sessionId);
      const client = await hub.client();
      await client.command("workflow/cancel", { sessionId, workflowRunId: exigir(workflowRunId) });
      return {};
    },

    "GET /api/tarefas/rotinas": async () => {
      const { rotinas } = await ler();
      return { rotinas: rotinas.map((r) => ({ ...r, ultima: ultimaDe(r) })) };
    },
    "POST /api/tarefas/rotina-salvar": salvar,
    "POST /api/tarefas/rotina-ligar": async ({ id, ligada }) => {
      await mudar((dados) => {
        const rotina = achar(dados, id);
        if (!ligada) return Object.assign(rotina, { ligada: false, proxima: null });
        // Ligar de novo começa a contar de agora: não recupera o que ficou para trás.
        const proxima = proximaExecucao(rotina.quando, agora());
        if (!proxima) throw new UserError("O dia e horário dela já passaram. Edite a rotina e escolha outro.", 409);
        delete rotina.pulada;
        return Object.assign(rotina, { ligada: true, proxima });
      });
      avisarRotinas();
      return {};
    },
    "POST /api/tarefas/rotina-rodar": async ({ id }) => {
      const rotina = achar(await ler(), id);
      if (ocupada(rotina)) {
        throw new UserError("Esta rotina ainda está rodando. Abra a conversa dela para ver.", 409);
      }
      return executar(rotina, false);
    },
    "POST /api/tarefas/rotina-apagar": async ({ id }) => {
      await mudar((dados) => {
        achar(dados, id);
        dados.rotinas = dados.rotinas.filter((r) => r.id !== id);
      });
      avisarRotinas();
      return {};
    },
  };

  let primeiro;
  let relogio;
  if (automatico) {
    const intervalo = Number(process.env.MUSE_WEB_ROTINAS_MS) || 20_000;
    primeiro = setTimeout(tick, Math.min(intervalo, 8_000));
    relogio = setInterval(tick, intervalo);
    primeiro.unref();
    relogio.unref();
  }

  return {
    routes,
    tick,
    async close() {
      clearTimeout(primeiro);
      clearInterval(relogio);
      for (const timer of avisos.values()) clearTimeout(timer);
      await fila;
      const dono = await readFile(trava, "utf8").then(JSON.parse).catch(() => null);
      if (dono?.pid === process.pid) await rm(trava, { force: true });
    },
  };
}
