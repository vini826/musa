// Painel "Tarefas" (o que roda em segundo plano na conversa) e página "Rotinas" (pedidos agendados).

const ESTADOS_SUBAGENTE = {
  comecando: "Começando", rodando: "Rodando", encerrando: "Encerrando", terminou: "Terminou",
  parado: "Parado", falhou: "Falhou", atencao: "Precisa de atenção",
};
const FINS = {
  completed: "Terminou", failed: "Falhou", cancelled: "Parado", canceled: "Parado",
  rejected: "Recusado", timedOut: "Passou do tempo", interrupted: "Interrompido",
};
const SITUACOES = {
  rodando: "Rodando agora", esperando: "Esperando sua resposta", terminou: "Terminou", falhou: "Falhou",
  parada: "Parada", interrompida: "Interrompida (o programa fechou)",
  perdida: "Não rodou: o programa ficou fechado por mais de 7 dias",
};
const MODOS = { promptUnmatched: "Pergunta antes de comandos", denyUnmatched: "Recusa comandos sem regra" };
const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const ICONE_TAREFAS = "M3 4.5h14v4.2H3zM3 11.3h14v4.2H3zM5.6 6.6h.01M5.6 13.4h.01";
const ICONE_ROTINAS = "M10 3.2a6.8 6.8 0 1 0 0 13.6 6.8 6.8 0 0 0 0-13.6zM10 6.4V10l2.6 1.7";

export default function (ui) {
  const { h, icon, api, attempt, state, reveal } = ui;
  ui.addIcon("tarefas", ICONE_TAREFAS);
  ui.addIcon("rotinas", ICONE_ROTINAS);
  painelDeTarefas();
  paginaDeRotinas();

  // ---------- painel de tarefas ----------

  function painelDeTarefas() {
    let corpo = null; // o painel aberto, ou null
    let desenhado = "";
    let pedido = 0;
    let relogio;
    const abertos = new Set();
    const parando = new Set();

    const tempo = (ms) => {
      const s = Math.max(0, Math.round(ms / 1000));
      if (s < 60) return `${s} s`;
      if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
      return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
    };
    const cronometro = (inicio) => inicio && h("span", { class: "number tarefa-tempo", "data-inicio": String(inicio) }, tempo(Date.now() - inicio));

    function detalhe(chave, rotulo, texto) {
      const caixa = h("details", { class: "tarefa-mais", open: abertos.has(chave) },
        h("summary", {}, icon("chevron"), h("span", {}, rotulo)),
        h("pre", {}, reveal(texto)));
      caixa.addEventListener("toggle", () => {
        if (caixa.open) abertos.add(chave);
        else abertos.delete(chave);
      });
      return caixa;
    }

    function botaoParar(chave, rota, dados, nome) {
      return h("button", {
        class: "button tarefa-parar", type: "button", disabled: parando.has(chave), "aria-label": `Parar ${nome}`,
        onclick: async (event) => {
          parando.add(chave);
          event.currentTarget.disabled = true;
          const ok = await attempt(async () => {
            await api(`tarefas/${rota}`, dados);
            return true;
          });
          if (!ok) parando.delete(chave);
          desenhado = "";
          atualizar();
        },
      }, icon("stop"), "Parar");
    }

    const cartao = ({ titulo, estado, classe, tempoDe, linhas = [], botao }) => h("article", { class: "tarefa" },
      h("div", { class: "tarefa-cabeca" },
        h("strong", { title: titulo }, titulo),
        botao),
      h("p", { class: "tarefa-estado" }, h("span", { class: `tarefa-marca ${classe}` }), h("span", {}, estado), tempoDe),
      ...linhas);

    const secao = (titulo, filhos) => filhos.length > 0 && h("section", { class: "tarefa-secao" }, h("h3", {}, titulo), ...filhos);

    function montar(sessionId, dados) {
      const comandos = dados.comandos.map((t) => cartao({
        titulo: reveal(t.titulo ?? t.comando ?? "Comando"),
        estado: t.segundoPlano ? "Em segundo plano" : "Rodando na conversa",
        classe: "ativa",
        tempoDe: cronometro(t.inicio),
        linhas: [t.comando && h("code", { class: "tarefa-comando" }, reveal(t.comando))],
        botao: t.segundoPlano && botaoParar(t.id, "parar", { sessionId, taskId: t.id }, "comando"),
      }));
      const fluxos = dados.fluxos.map((f) => cartao({
        titulo: reveal(f.nome),
        estado: `Fluxo de trabalho · ${f.ajudantes} ${f.ajudantes === 1 ? "ajudante" : "ajudantes"}`,
        classe: "ativa",
        tempoDe: cronometro(f.inicio),
        botao: f.podeParar && botaoParar(f.id, "parar-fluxo", { sessionId, workflowRunId: f.id }, f.nome),
      }));
      const subagentes = dados.subagentes.map((s) => {
        const ativo = s.estado === "rodando" || s.estado === "comecando";
        return cartao({
          titulo: reveal(s.nome),
          estado: ESTADOS_SUBAGENTE[s.estado] ?? s.estado,
          classe: ativo ? "ativa" : s.estado === "terminou" ? "boa" : s.estado === "atencao" ? "atencao" : "ruim",
          tempoDe: ativo ? cronometro(s.inicio) : s.duracaoMs !== null && h("span", { class: "number tarefa-tempo" }, tempo(s.duracaoMs)),
          linhas: [
            s.objetivo && h("p", { class: "tarefa-objetivo", title: s.objetivo }, reveal(s.objetivo)),
            s.resultado && detalhe(`r:${s.id}`, "Ver o resultado", s.resultado),
          ],
          botao: s.podeParar && botaoParar(s.id, "parar-subagente", { sessionId, subagentId: s.id }, s.nome),
        });
      });
      const terminadas = dados.terminadas.map((t) => cartao({
        titulo: reveal(t.titulo ?? "Comando"),
        estado: `${t.fluxo ? "Fluxo de trabalho · " : ""}${FINS[t.situacao] ?? t.situacao}`,
        classe: t.situacao === "completed" ? "boa" : "ruim",
        linhas: [
          t.comando && h("code", { class: "tarefa-comando" }, reveal(t.comando)),
          t.saida && detalhe(`s:${t.id}`, "Ver a saída", t.saida),
        ],
      }));

      const vazio = !comandos.length && !fluxos.length && !subagentes.length && !terminadas.length;
      return [
        dados.aviso && h("p", { class: "hint" }, dados.aviso),
        vazio && h("div", { class: "tarefa-vazio" },
          h("p", {}, "Nada rodando em segundo plano."),
          h("p", { class: "hint" }, "Aqui aparecem os comandos que continuam rodando, os subagentes (ajudantes que o Muse chama) e os fluxos de trabalho desta conversa.")),
        secao("Rodando agora", [...comandos, ...fluxos]),
        secao("Subagentes", subagentes),
        secao("Terminadas", terminadas),
      ].filter(Boolean);
    }

    async function atualizar() {
      if (!corpo?.isConnected) {
        clearInterval(relogio);
        relogio = undefined;
        corpo = null;
        return;
      }
      const alvo = corpo;
      const sessionId = state.current?.sessionId;
      const vez = ++pedido;
      if (!sessionId) {
        alvo.replaceChildren(h("p", { class: "hint" }, "Abra uma conversa para ver o que está rodando nela."));
        desenhado = "";
        return;
      }
      let dados;
      try {
        dados = await api(`tarefas/lista?sessionId=${encodeURIComponent(sessionId)}`);
      } catch (error) {
        if (vez !== pedido || alvo !== corpo) return;
        desenhado = "";
        alvo.replaceChildren(h("p", { class: "hint" }, error.message));
        return;
      }
      if (vez !== pedido || alvo !== corpo) return;
      marcarSelo(sessionId, dados);
      // Só redesenha quando algo muda; o tempo corre por conta própria.
      const agora = JSON.stringify([sessionId, dados]);
      if (agora === desenhado) return;
      desenhado = agora;
      alvo.replaceChildren(...montar(sessionId, dados));
    }

    let passos = 0;
    function passo() {
      if (!corpo?.isConnected) return atualizar();
      for (const relogios of corpo.querySelectorAll("[data-inicio]")) relogios.textContent = tempo(Date.now() - Number(relogios.dataset.inicio));
      passos += 1;
      if (passos % 3 === 0 && !document.hidden) atualizar();
    }

    ui.addPanel({
      id: "tarefas", label: "Tarefas", icon: "tarefas",
      render: (body) => {
        corpo = body;
        desenhado = "";
        body.replaceChildren(h("p", { class: "hint" }, "Lendo as tarefas…"));
        relogio ??= setInterval(passo, 1000);
        atualizar();
      },
    });
    const botao = ui.$("header-extra").lastElementChild;

    // Um ponto no botão avisa que há algo rodando, mesmo com o painel fechado.
    function marcarSelo(sessionId, dados) {
      if (state.current?.sessionId !== sessionId) return;
      const ativas = dados.comandos.filter((t) => t.segundoPlano).length + dados.fluxos.length
        + dados.subagentes.filter((s) => s.podeParar).length;
      ui.badgePanel("tarefas", ativas > 0);
      botao.title = ativas > 0 ? `Tarefas (${ativas} rodando)` : "Tarefas";
    }
    async function conferirSelo() {
      const sessionId = state.current?.sessionId;
      if (!sessionId) {
        ui.badgePanel("tarefas", false);
        botao.title = "Tarefas";
        return;
      }
      const dados = await api(`tarefas/lista?sessionId=${encodeURIComponent(sessionId)}`).catch(() => null);
      if (dados) marcarSelo(sessionId, dados);
    }

    ui.onChange(conferirSelo);
    ui.on("tarefas:mudou", ({ sessionId }) => {
      if (state.current?.sessionId !== sessionId) return;
      if (corpo?.isConnected) atualizar();
      else conferirSelo();
    });
    ui.addCommand({ name: "tarefas", hint: "Ver o que roda em segundo plano", run: () => corpo?.isConnected || ui.openPanel("tarefas") });
  }

  // ---------- página de rotinas ----------

  function paginaDeRotinas() {
    let atualizarPagina = null;

    const relogio = (data) => data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    function quandoFoi(ms) {
      const data = new Date(ms);
      const meiaNoite = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const dias = Math.round((meiaNoite(data) - meiaNoite(new Date())) / 86_400_000);
      const dia = dias === 0 ? "hoje" : dias === 1 ? "amanhã" : dias === -1 ? "ontem"
        : data.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
      return `${dia} às ${relogio(data)}`;
    }
    function descrever(q) {
      if (q.tipo === "horas") return q.cada === 1 ? "A cada hora" : `A cada ${q.cada} horas`;
      if (q.tipo === "diario") return `Todo dia às ${q.hora}`;
      if (q.tipo === "semanal") return `${q.dias.map((d) => DIAS[d]).join(", ")} às ${q.hora}`;
      return `Uma vez, em ${q.data.split("-").reverse().join("/")} às ${q.hora}`;
    }
    const projetos = () => state.overview.projects.filter((p) => p.exists);

    function dialogo(titulo, ...filhos) {
      const caixa = h("dialog", { class: "rotina-dialogo", "aria-label": titulo }, h("h2", {}, titulo), ...filhos);
      caixa.addEventListener("close", () => caixa.remove());
      document.body.append(caixa);
      return caixa;
    }

    function formulario(rotina) {
      const q = rotina?.quando ?? { tipo: "diario" };
      const emUmaHora = new Date(Date.now() + 3_600_000);
      const doisDigitos = (n) => String(n).padStart(2, "0");
      const diaDe = (d) => `${d.getFullYear()}-${doisDigitos(d.getMonth() + 1)}-${doisDigitos(d.getDate())}`;

      const nome = h("input", { type: "text", maxLength: 80, value: rotina?.nome ?? "", placeholder: "Ex.: Resumo da manhã", required: true });
      const pedido = h("textarea", { rows: 4, required: true, placeholder: "Ex.: Veja o que mudou neste projeto desde ontem e me faça um resumo curto." });
      pedido.value = rotina?.pedido ?? "";
      const lista = projetos();
      const projeto = h("select", {}, lista.map((p) => h("option", { value: p.path, title: p.path }, p.name)));
      const inicial = rotina?.project ?? ui.folder();
      const escolhido = lista.find((p) => ui.samePath(p.path, inicial));
      if (escolhido) projeto.value = escolhido.path;
      const tipo = h("select", {},
        h("option", { value: "uma" }, "Uma vez"),
        h("option", { value: "diario" }, "Todo dia"),
        h("option", { value: "semanal" }, "Alguns dias da semana"),
        h("option", { value: "horas" }, "A cada algumas horas"));
      tipo.value = q.tipo;
      const data = h("input", { type: "date", value: q.data ?? diaDe(emUmaHora), min: diaDe(new Date()) });
      const hora = h("input", { type: "time", value: q.hora ?? "09:00" });
      const cada = h("input", { type: "number", min: "1", max: "168", step: "1", value: String(q.cada ?? 2) });
      const dias = DIAS.map((rotulo, i) => h("input", { type: "checkbox", value: String(i), checked: (q.dias ?? [1, 2, 3, 4, 5]).includes(i) }));

      const campo = (rotulo, controle, classe = "") => h("label", { class: `rotina-campo ${classe}` }, h("span", {}, rotulo), controle);
      const campoData = campo("Dia", data);
      const campoHora = campo("Horário", hora);
      const campoHoras = campo("De quantas em quantas horas", cada);
      const campoDias = h("fieldset", { class: "rotina-dias" }, h("legend", {}, "Dias"),
        h("div", {}, dias.map((caixa, i) => h("label", {}, caixa, h("span", {}, DIAS[i])))));
      const ajustar = () => {
        campoData.hidden = tipo.value !== "uma";
        campoHora.hidden = tipo.value === "horas";
        campoHoras.hidden = tipo.value !== "horas";
        campoDias.hidden = tipo.value !== "semanal";
      };
      tipo.addEventListener("change", ajustar);
      ajustar();

      const modo = (valor, rotulo, dica) => h("label", { class: "option" },
        h("input", { type: "radio", name: "modo", value: valor, checked: (rotina?.modo ?? "promptUnmatched") === valor }),
        h("span", {}, rotulo, h("small", {}, dica)));
      const erro = h("p", { class: "rotina-erro", role: "alert", hidden: true });
      const salvar = h("button", { class: "button primary", type: "submit" }, "Salvar rotina");

      const form = h("form", { class: "rotina-form", novalidate: "" },
        campo("Nome", nome),
        campo("O que o Muse deve fazer", pedido),
        campo("Projeto", projeto),
        h("div", { class: "rotina-linha" }, campo("Quando", tipo), campoData, campoHora, campoHoras),
        campoDias,
        h("fieldset", {}, h("legend", {}, "Se ele quiser rodar um comando que você ainda não liberou"),
          modo("promptUnmatched", "Perguntar", "O pedido aparece na conversa e a rotina espera sua resposta."),
          modo("denyUnmatched", "Recusar", "O comando não roda e ele segue sem ele.")),
        h("p", { class: "hint" }, "Nas duas opções, ele cria e altera arquivos dentro da pasta do projeto sem perguntar. Cada execução abre uma conversa nova e gasta uso do plano."),
        erro,
        h("div", { class: "picker-actions" },
          h("button", { class: "button", type: "button", onclick: () => caixa.close() }, "Cancelar"),
          salvar));
      const caixa = dialogo(rotina ? "Editar rotina" : "Nova rotina", form);

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        salvar.disabled = true;
        erro.hidden = true;
        try {
          await api("tarefas/rotina-salvar", {
            id: rotina?.id,
            nome: nome.value,
            pedido: pedido.value,
            project: projeto.value,
            modo: form.querySelector("input[name=modo]:checked")?.value,
            quando: {
              tipo: tipo.value, data: data.value, hora: hora.value, cada: Number(cada.value),
              dias: dias.filter((c) => c.checked).map((c) => Number(c.value)),
            },
          });
          caixa.close();
          atualizarPagina?.();
        } catch (error) {
          erro.textContent = error.message;
          erro.hidden = false;
          salvar.disabled = false;
        }
      });
      caixa.showModal();
      nome.focus();
    }

    async function mandar(rota, dados) {
      const ok = await attempt(async () => (await api(`tarefas/${rota}`, dados)) && true);
      atualizarPagina?.();
      return ok;
    }

    function confirmarApagar(rotina) {
      const caixa = dialogo("Apagar esta rotina?",
        h("p", {}, `“${rotina.nome}” deixa de rodar. As conversas que ela já abriu continuam guardadas.`),
        h("form", { method: "dialog", class: "picker-actions" },
          h("button", { class: "button", type: "submit", autofocus: true }, "Cancelar"),
          h("button", { class: "button primary", type: "button", onclick: () => { caixa.close(); mandar("rotina-apagar", { id: rotina.id }); } }, "Apagar")));
      caixa.showModal();
    }

    function cartao(rotina) {
      const projeto = projetos().find((p) => ui.samePath(p.path, rotina.project));
      const { ultima } = rotina;
      const viva = ultima?.situacao === "rodando" || ultima?.situacao === "esperando";
      const chave = h("input", { type: "checkbox", checked: rotina.ligada, "aria-label": `Ligar a rotina ${rotina.nome}` });
      chave.addEventListener("change", async () => {
        chave.disabled = true;
        if (!(await mandar("rotina-ligar", { id: rotina.id, ligada: chave.checked }))) {
          chave.checked = rotina.ligada;
          chave.disabled = false;
        }
      });
      const linha = (rotulo, ...valor) => h("div", { class: "rotina-par" }, h("dt", {}, rotulo), h("dd", {}, ...valor));
      return h("article", { class: rotina.ligada ? "rotina" : "rotina desligada" },
        h("div", { class: "rotina-cabeca" },
          h("h3", {}, rotina.nome),
          h("label", { class: "rotina-chave" }, chave, h("span", {}, rotina.ligada ? "Ligada" : "Desligada"))),
        h("p", { class: "rotina-resumo" }, [descrever(rotina.quando), projeto?.name ?? ui.folderName(rotina.project), MODOS[rotina.modo] ?? MODOS.promptUnmatched].join(" · ")),
        h("p", { class: "rotina-pedido", title: rotina.pedido }, rotina.pedido),
        !projeto && h("p", { class: "rotina-alerta" }, "A pasta deste projeto não está mais na lista. Adicione a pasta de novo ou edite a rotina."),
        h("dl", {},
          linha("Próxima", rotina.ligada && rotina.proxima
            ? (rotina.proxima <= Date.now() ? "em instantes" : quandoFoi(rotina.proxima))
            : "nenhuma"),
          linha("Última", !ultima ? "ainda não rodou" : h("span", { class: `rotina-situacao ${ultima.situacao}` },
            `${quandoFoi(ultima.em)} · ${SITUACOES[ultima.situacao] ?? ultima.situacao}${ultima.atrasada ? " (rodou atrasada)" : ""}`))),
        ultima?.mensagem && h("p", { class: "rotina-alerta" }, ultima.mensagem),
        rotina.pulada && h("p", { class: "rotina-alerta" }, `O horário de ${quandoFoi(rotina.pulada)} foi pulado: a execução anterior ainda não tinha terminado.`),
        h("div", { class: "rotina-botoes" },
          h("button", {
            class: "button", type: "button", disabled: viva,
            onclick: async (event) => {
              event.currentTarget.disabled = true;
              await mandar("rotina-rodar", { id: rotina.id });
            },
          }, "Rodar agora"),
          ultima?.sessionId && h("button", { class: "button", type: "button", onclick: () => ui.openSession(ultima.sessionId) }, "Abrir conversa"),
          h("span", { class: "rotina-folga" }),
          h("button", { class: "button", type: "button", onclick: () => formulario(rotina) }, "Editar"),
          h("button", { class: "button", type: "button", onclick: () => confirmarApagar(rotina) }, "Apagar")));
    }

    function render(container) {
      let desenhado = "";
      let pedido = 0;
      const lista = h("div", { class: "rotinas-lista" }, h("p", { class: "hint" }, "Lendo as rotinas…"));
      const nova = h("button", {
        class: "button primary", type: "button",
        onclick: () => (projetos().length ? formulario() : ui.banner("Adicione a pasta de um projeto antes de criar uma rotina.")),
      }, icon("plus"), "Nova rotina");
      container.replaceChildren(h("div", { class: "rotinas" },
        h("div", { class: "rotinas-topo" }, h("p", {}, "Pedidos que o Muse faz sozinho, no horário marcado."), nova),
        h("div", { class: "rotinas-aviso" }, icon("rotinas"),
          h("p", {}, h("strong", {}, "Só roda com a Musa aberta. "),
            "Se ela estiver fechada (ou o computador desligado) na hora marcada, a rotina roda uma única vez quando você abrir de novo, se o atraso for de até 7 dias.")),
        lista));

      const atualizar = async () => {
        const vez = ++pedido;
        let rotinas;
        try {
          ({ rotinas } = await api("tarefas/rotinas"));
        } catch (error) {
          if (vez !== pedido) return;
          desenhado = "";
          lista.replaceChildren(h("p", { class: "rotina-alerta" }, error.message));
          return;
        }
        if (vez !== pedido) return;
        // A data de hoje entra na comparação para "hoje" e "amanhã" não ficarem velhos.
        const marca = JSON.stringify([rotinas, projetos(), new Date().toDateString()]);
        if (marca === desenhado) return;
        desenhado = marca;
        lista.replaceChildren(...(rotinas.length
          ? rotinas.map(cartao)
          : [h("p", { class: "rotinas-vazio" }, "Nenhuma rotina ainda. Crie uma para o Muse, por exemplo, resumir o projeto toda manhã.")]));
      };
      atualizarPagina = atualizar;
      atualizar();
      const repetir = setInterval(atualizar, 4000);
      return () => {
        clearInterval(repetir);
        atualizarPagina = null;
      };
    }

    ui.addPage({ id: "rotinas", label: "Rotinas", icon: "rotinas", render });
    ui.on("tarefas:rotinas", () => atualizarPagina?.());
    ui.addCommand({ name: "rotinas", hint: "Pedidos agendados", run: () => ui.openPage("rotinas") });
  }
}
