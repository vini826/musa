// Painel de tarefas e rotinas. Os testes de agenda usam um Muse de mentira e um relógio falso;
// os de tela usam o Muse Web de teste (modo echo).
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const HORA = 3_600_000;
const DIA = 24 * HORA;
const local = (dia, hora = 0, minuto = 0) => new Date(2026, 11, dia, hora, minuto).getTime(); // dezembro de 2026

// projects.mjs lê a pasta de dados ao ser carregado: nada aqui pode chegar perto da de quem usa.
const dadosSoDoTeste = await tempFolder("tarefas-unidade");
process.env.MUSE_WEB_DATA = dadosSoDoTeste.folder;
const { default: tarefas, proximaExecucao, validar } = await import("../recursos/tarefas.mjs");
after(() => dadosSoDoTeste.remove());

describe("horários", () => {
  test("todo dia, dias da semana, a cada N horas e uma vez", () => {
    const agora = local(23, 10); // quarta-feira
    assert.equal(proximaExecucao({ tipo: "diario", hora: "11:00" }, agora), local(23, 11));
    assert.equal(proximaExecucao({ tipo: "diario", hora: "10:00" }, agora), local(24, 10));
    assert.equal(proximaExecucao({ tipo: "semanal", hora: "09:00", dias: [1] }, agora), local(28, 9));
    assert.equal(proximaExecucao({ tipo: "semanal", hora: "09:00", dias: [3] }, agora), local(30, 9));
    assert.equal(proximaExecucao({ tipo: "horas", cada: 6 }, agora), agora + 6 * HORA);
    assert.equal(proximaExecucao({ tipo: "uma", data: "2026-12-24", hora: "08:30" }, agora), local(24, 8, 30));
    assert.equal(proximaExecucao({ tipo: "uma", data: "2026-12-22", hora: "08:30" }, agora), null);
  });

  test("recusa o que não serve, inclusive Ignorar permissões", () => {
    const boa = { nome: "a", pedido: "b", project: "C:\\x", modo: "promptUnmatched", quando: { tipo: "horas", cada: 2 } };
    assert.equal(validar(boa).nome, "a");
    for (const errada of [
      { modo: "allowAll" }, { modo: "onRequest" }, { modo: undefined }, { nome: " " }, { pedido: "" }, { project: "" },
      { quando: { tipo: "horas", cada: 0 } }, { quando: { tipo: "diario", hora: "25:00" } },
      { quando: { tipo: "semanal", hora: "09:00", dias: [] } }, { quando: { tipo: "uma", data: "2026-02-30", hora: "09:00" } },
    ]) assert.throws(() => validar({ ...boa, ...errada }), Error, JSON.stringify(errada));
  });
});

/** Recurso ligado a um Muse de mentira, com o relógio na mão. */
async function montar(rotinas, { inicio = local(23, 10) } = {}) {
  const dados = await tempFolder("agenda");
  const projeto = await tempFolder("projeto");
  const relogio = { agora: inicio };
  const abertas = [];
  const conversas = new Map();
  let observador;
  const context = {
    data: dados.folder,
    UserError: class extends Error {},
    emit: () => {},
    rootFor: async (query) => {
      if (query.get("project") !== projeto.folder) throw new Error("Projeto desconhecido.");
      return projeto.folder;
    },
    hub: {
      observe: (f) => (observador = f),
      explain: (error) => error.message,
      start: async (opcoes) => {
        const sessionId = `s${abertas.length + 1}`;
        abertas.push({ sessionId, ...opcoes });
        conversas.set(sessionId, { approvals: [], questions: [] });
        return { sessionId };
      },
      send: async (sessionId, { text }) => (abertas.find((a) => a.sessionId === sessionId).texto = text),
      view: (sessionId) => {
        if (!conversas.has(sessionId)) throw new Error("fechada");
        return { meta: conversas.get(sessionId) };
      },
    },
  };
  const arquivo = path.join(dados.folder, "rotinas.json");
  await writeFile(arquivo, JSON.stringify({
    rotinas: rotinas.map((r, i) => ({ id: `r${i}`, nome: `r${i}`, pedido: `pedido ${i}`, project: projeto.folder, modo: "promptUnmatched", ligada: true, ...r })),
  }));
  const recurso = await tarefas(context, { agora: () => relogio.agora, automatico: false, nomear: () => {} });
  const ler = async () => JSON.parse(await readFile(arquivo, "utf8")).rotinas;
  const terminar = async (sessionId) => {
    observador({ sessionId, method: "turn/completed", params: { terminal: "completed" } });
    await recurso.routes["GET /api/tarefas/rotinas"]();
    await new Promise((resolve) => setTimeout(resolve, 80));
  };
  return {
    recurso, relogio, abertas, conversas, ler, terminar, context, dados: dados.folder,
    async limpar() {
      await recurso.close();
      await dados.remove();
      await projeto.remove();
    },
  };
}

describe("agenda", () => {
  const diario = { quando: { tipo: "diario", hora: "09:00" }, proxima: local(13, 9) };

  test("depois de dias desligado: uma vez por rotina, uma de cada vez, sem repetir", async () => {
    const m = await montar([diario, diario, { quando: { tipo: "horas", cada: 1 }, proxima: local(20, 9) }]);
    await m.recurso.tick();
    await m.recurso.tick();
    assert.equal(m.abertas.length, 1, "não dispara várias de uma vez");
    for (let i = 0; i < 6; i += 1) {
      m.relogio.agora += 61_000;
      await m.recurso.tick();
    }
    assert.equal(m.abertas.length, 3, "cada rotina rodou só uma vez");
    assert.deepEqual(m.abertas.map((a) => a.texto).sort(), ["pedido 0", "pedido 1", "pedido 2"]);
    const rotinas = await m.ler();
    assert.equal(rotinas[0].proxima, local(24, 9));
    assert.ok(rotinas.every((r) => r.proxima > m.relogio.agora && r.ultima.atrasada));
    await m.limpar();
  });

  test("uma vez só: roda atrasada até 7 dias, depois disso fica como perdida", async () => {
    const m = await montar([
      { quando: { tipo: "uma", data: "2026-12-01", hora: "09:00" }, proxima: local(1, 9) },
      { quando: { tipo: "uma", data: "2026-12-20", hora: "09:00" }, proxima: local(20, 9) },
    ]);
    await m.recurso.tick();
    const [velha, recente] = await m.ler();
    assert.equal(velha.ultima.situacao, "perdida");
    assert.equal(velha.ligada, false);
    assert.equal(recente.ligada, false);
    assert.equal(recente.ultima.situacao, "rodando");
    assert.equal(m.abertas.length, 1);
    await m.limpar();
  });

  test("atrasada e quase na hora da próxima: espera a próxima", async () => {
    const m = await montar([diario], { inicio: local(23, 8, 50) });
    await m.recurso.tick();
    assert.equal(m.abertas.length, 0);
    assert.equal((await m.ler())[0].proxima, local(23, 9));
    await m.limpar();
  });

  test("não abre outra enquanto a anterior roda ou espera resposta", async () => {
    const m = await montar([{ quando: { tipo: "horas", cada: 1 }, proxima: local(23, 10) }]);
    await m.recurso.tick();
    m.relogio.agora += HORA;
    await m.recurso.tick();
    assert.equal(m.abertas.length, 1);
    assert.ok((await m.ler())[0].pulada);
    await assert.rejects(m.recurso.routes["POST /api/tarefas/rotina-rodar"]({ id: "r0" }), /ainda está rodando/);

    await m.terminar("s1");
    assert.equal((await m.ler())[0].ultima.situacao, "terminou");
    m.conversas.get("s1").approvals.push({}); // um pedido de aprovação depois da resposta
    const { rotinas } = await m.recurso.routes["GET /api/tarefas/rotinas"]();
    assert.equal(rotinas[0].ultima.situacao, "esperando");
    m.conversas.get("s1").approvals.pop();
    m.relogio.agora += HORA;
    await m.recurso.tick();
    assert.equal(m.abertas.length, 2);
    m.conversas.clear(); // o Muse Web foi fechado no meio
    assert.equal((await m.recurso.routes["GET /api/tarefas/rotinas"]()).rotinas[0].ultima.situacao, "interrompida");
    await m.limpar();
  });

  test("nunca ignora permissões, nem com o arquivo editado à mão", async () => {
    const m = await montar([{ ...diario, modo: "allowAll" }, { ...diario, modo: "denyUnmatched" }]);
    await m.recurso.tick();
    m.relogio.agora += 61_000;
    await m.recurso.tick();
    assert.deepEqual(m.abertas.map((a) => a.approvalMode), ["promptUnmatched", "denyUnmatched"]);
    await m.limpar();
  });

  test("com outro Muse Web na mesma pasta de dados, só um dispara", async () => {
    const m = await montar([diario]);
    await mkdir(m.dados, { recursive: true });
    await writeFile(path.join(m.dados, "rotinas.lock"), JSON.stringify({ pid: process.ppid, em: m.relogio.agora }));
    await m.recurso.tick();
    assert.equal(m.abertas.length, 0);
    m.relogio.agora += 5 * 60_000; // o outro parou de dar sinal
    await m.recurso.tick();
    assert.equal(m.abertas.length, 1);
    await m.limpar();
  });

  test("desligar e ligar de novo não recupera o que passou", async () => {
    const m = await montar([diario]);
    await m.recurso.routes["POST /api/tarefas/rotina-ligar"]({ id: "r0", ligada: false });
    await m.recurso.tick();
    assert.equal(m.abertas.length, 0);
    await m.recurso.routes["POST /api/tarefas/rotina-ligar"]({ id: "r0", ligada: true });
    assert.equal((await m.ler())[0].proxima, local(24, 9));
    await m.limpar();
  });
});

describe("no programa (modo echo)", () => {
  let app;
  let browser;
  let project;
  const prints = process.env.PRINTS;
  const print = async (nome) => {
    if (prints) await browser.screenshot(path.join(prints, nome));
  };
  const rotinas = async () => (await app.api("tarefas/rotinas")).rotinas;
  const esperar = async (condicao, ms = 15_000) => {
    const fim = Date.now() + ms;
    for (;;) {
      const valor = await condicao();
      if (valor) return valor;
      assert.ok(Date.now() < fim, "não aconteceu a tempo");
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const botao = (texto, dentro = "document") =>
    browser.evaluate(`[...${dentro}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(texto)}).click()`);

  before(async () => {
    app = await startApp({ port: 4461, env: { MUSE_WEB_ROTINAS_MS: "300" } });
    project = await tempFolder("projeto");
    await app.api("projects/add", { path: project.folder });
    browser = await openBrowser(app.url);
    await browser.waitFor("document.querySelector('#nav-extra').textContent.includes('Rotinas') && document.querySelector('#projects .project')");
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await project?.remove();
  });

  test("a API só aceita projeto da lista e modos que perguntam ou recusam", async () => {
    const { projects } = await app.api("overview");
    const project = projects.at(-1).path;
    const base = { nome: "x", pedido: "y", project, modo: "promptUnmatched", quando: { tipo: "diario", hora: "09:00" } };
    await assert.rejects(app.api("tarefas/rotina-salvar", { ...base, modo: "allowAll" }), { status: 400 });
    await assert.rejects(app.api("tarefas/rotina-salvar", { ...base, project: "C:\\Windows" }), { status: 404 });
    await assert.rejects(app.api("tarefas/lista?sessionId=nao-existe"), { status: 409 });
    await assert.rejects(app.api("tarefas/parar", { sessionId: "nao-existe", taskId: "a" }), { status: 409 });
  });

  test("cria pela tela, roda agora e abre a conversa", async () => {
    await browser.evaluate("[...document.querySelectorAll('#nav-extra .nav')].find((b) => b.textContent.includes('Rotinas')).click()");
    await browser.waitFor("document.querySelector('#page').textContent.includes('Só roda com a Musa aberta')");
    await botao("Nova rotina");
    await browser.waitFor("document.querySelector('.rotina-dialogo[open]')");
    await browser.evaluate(`(() => {
      const form = document.querySelector(".rotina-form");
      form.querySelector("input[type=text]").value = "Resumo da manhã";
      form.querySelector("textarea").value = "rotina de teste: resuma o que mudou";
      const projeto = form.querySelector("select");
      projeto.value = [...projeto.options].find((o) => o.value.includes(${JSON.stringify(path.basename(project.folder))})).value;
    })()`);
    await print("tarefas-rotina-nova.png");
    await botao("Salvar rotina");
    await browser.waitFor("document.querySelector('.rotina h3')?.textContent === 'Resumo da manhã'");
    const [criada] = await rotinas();
    assert.equal(criada.modo, "promptUnmatched");
    assert.equal(criada.quando.tipo, "diario");
    assert.ok(criada.proxima > Date.now());

    await botao("Rodar agora");
    await browser.waitFor("document.querySelector('.rotina-situacao')?.classList.contains('terminou')", 30_000);
    // No modo echo a conversa não entra na lista do Muse; espera a tela buscar o nome dela.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await print("tarefas-rotinas.png");
    await botao("Abrir conversa");
    await browser.waitFor("document.querySelector('#transcript').textContent.includes('echo: rotina de teste')", 20_000);
    assert.equal(await browser.evaluate("document.querySelector('#title').textContent"), "Rotina: Resumo da manhã");
  });

  test("o painel Tarefas abre na conversa e diz que não há nada rodando", async () => {
    await browser.evaluate("document.querySelector('#header-extra [aria-label=Tarefas]').click()");
    await browser.waitFor("document.querySelector('#panel').textContent.includes('Nada rodando em segundo plano')");
    await print("tarefas-painel-vazio.png");
    await browser.evaluate("document.querySelector('#header-extra [aria-label=Tarefas]').click()");
    assert.deepEqual(browser.errors, []);
  });

  test("uma rotina vencida dispara sozinha, uma vez", async () => {
    const arquivo = path.join(app.data, "rotinas.json");
    const dados = JSON.parse(await readFile(arquivo, "utf8"));
    const antes = dados.rotinas[0].ultima.sessionId;
    dados.rotinas[0].proxima = Date.now() - DIA * 3;
    await writeFile(arquivo, JSON.stringify(dados));
    const depois = await esperar(async () => {
      const [r] = await rotinas();
      return r.ultima.sessionId !== antes && r.ultima.situacao === "terminou" && r;
    });
    assert.equal(depois.ultima.atrasada, true);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal((await rotinas())[0].ultima.sessionId, depois.ultima.sessionId);
  });

  test("desliga, edita e apaga", async () => {
    await browser.evaluate("[...document.querySelectorAll('#nav-extra .nav')].find((b) => b.textContent.includes('Rotinas')).click()");
    await browser.waitFor("document.querySelector('.rotina-chave input')");
    await browser.click(".rotina-chave input");
    await browser.waitFor("document.querySelector('.rotina.desligada')");
    assert.equal((await rotinas())[0].proxima, null);
    await botao("Editar");
    await browser.evaluate(`(() => {
      const tipo = document.querySelectorAll(".rotina-form select")[1];
      tipo.value = "semanal";
      tipo.dispatchEvent(new Event("change"));
    })()`);
    await print("tarefas-rotina-editar.png");
    await botao("Salvar rotina");
    await browser.waitFor("document.querySelector('.rotina-resumo')?.textContent.includes('Seg, Ter')");
    assert.equal((await rotinas())[0].ligada, false);
    await botao("Apagar");
    await botao("Apagar", "document.querySelector('.rotina-dialogo[open]')");
    await browser.waitFor("document.querySelector('.rotinas-vazio')");
    assert.deepEqual(await rotinas(), []);
    assert.deepEqual(browser.errors.filter((e) => !/40[49]/.test(e)), []);
  });
});
