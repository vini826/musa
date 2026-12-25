# Musa (antes Muse Web): guia para IAs e pessoas

O programa se chama **Musa**; pastas (`.muse-web`), variáveis, rotas e alguns textos mantêm o nome antigo, "Muse Web".

Interface local, em português, para o Muse Code (agente de programação da Meta que roda no terminal). Um servidor Node abre o `muse serve` em segundo plano e mostra no navegador a conversa, os arquivos alterados e os pedidos de aprovação. Projeto independente, sem vínculo com a Meta nem com a Anthropic. Código, textos e ícones são próprios: não copie código nem arte de outros produtos.

Quem usa não é necessariamente programador: responda em português do Brasil, em linguagem simples, e faça a instalação por ela quando puder.

## Instalar em um computador novo (Windows)

O que precisa ter:

1. **Node.js 20 ou mais novo.** Conferir com `node --version`. Se faltar: `winget install OpenJS.NodeJS.LTS`.
2. **Git**, para baixar o projeto. Conferir com `git --version`. Se faltar: `winget install Git.Git`.
3. **Muse Code.** Conferir com `muse --version`. Se faltar, no PowerShell: `irm https://dev.meta.ai/install.ps1 | iex` (instalador oficial da Meta).
4. **Login no Muse Code.** Rodar `muse login` e seguir as instruções. A própria pessoa faz o login; nunca peça a senha ou a chave dela.

5. **FFmpeg**, só para falar pelo microfone. Conferir com `ffmpeg -version`. Se faltar: `winget install Gyan.FFmpeg.Essentials`.

Depois de instalar qualquer um deles, abra um terminal novo. Então:

```powershell
git clone https://github.com/vini826/musa.git
cd musa
powershell -ExecutionPolicy Bypass -File instalar.ps1
npm ci
npm run checar-aprovacao
```

O `instalar.ps1` copia o programa para `%USERPROFILE%\.muse-web\app`, baixa as dependências e cria o atalho **Muse Web** na área de trabalho. As duas últimas linhas confirmam que o Muse pergunta antes de rodar comandos; o resultado esperado são seis linhas começando com `OK`.

**macOS e Linux:** o código foi escrito para funcionar, mas nunca foi testado neles. Não há instalador: `npm ci` e `npm start`. O Muse precisa estar no `PATH`.

## Usar

- Abrir pelo atalho. O endereço é `http://127.0.0.1:4317`, ou a próxima porta livre se outro programa ocupar essa.
- Clicar de novo no atalho com o programa aberto só abre outra aba.
- Encerrar: fechar a janela minimizada "Muse Web".
- **Como programa** (o principal), sem o navegador: `powershell -ExecutionPolicy Bypass -File programa\instalar.ps1` cria o atalho **Musa**. A versão web (atalho **Muse Web**) fica de reserva; use uma de cada vez. Ver [docs/programa.md](docs/programa.md).

## Atualizar

- **O Muse Web:** `git pull` no clone e rodar `instalar.ps1` e `programa\instalar.ps1` de novo. Feche o programa antes.
- **Quando o Muse Code atualizar:** o SDK segue a mesma versão do Muse. Se a barra lateral avisar que são diferentes, no clone: `npm install @muse-code/sdk@VERSAO --save-exact`, depois `npm run checar-aprovacao`, `instalar.ps1` e commit.

## O que não fica no GitHub

- As conversas: o Muse guarda em `%USERPROFILE%\.local\share\muse`. Em outro computador, o histórico começa vazio.
- O login: `%USERPROFILE%\.config\muse\auth.json`. Nunca leia, copie nem faça commit dele.
- A lista de projetos da barra lateral: `%USERPROFILE%\.muse-web\projects.json`.

## Como o código funciona

Sem framework e sem etapa de build. Dependências: o SDK oficial (`@muse-code/sdk`), e `node-pty` e `@xterm/*` para o terminal e o ditado ao vivo.

```
navegador (public/) --HTTP + SSE--> server.mjs --> muse.mjs --SDK--> muse serve
```

| Arquivo | Papel |
|---|---|
| `server.mjs` | Servidor HTTP em `127.0.0.1`, rotas `/api/*`, eventos em `/api/events`, proteções |
| `muse.mjs` | `MuseHub` (um processo `muse serve`) e `LiveSession` (uma conversa aberta) |
| `projects.mjs` | Lista de projetos, seletor de pastas e preferências (fixar, arquivar, nome) |
| `workspace.mjs` | Branch, alterações do Git e busca de arquivos para o `@`. Só lê |
| `voice.mjs` | Gravação do microfone para texto, com `muse voice transcribe` |
| `public/app.js` | Barra lateral, cabeçalho, linha abaixo da caixa e eventos |
| `public/conversa.css` | Estilo da conversa |
| `recursos/sem-pasta.mjs` | Conversas em "Nenhuma pasta": uma pasta por conversa em `Documentos\\Musa` |
| `recursos/programa.mjs` + `mcp/programa-mcp.mjs` | O Muse conhece e usa o próprio programa (conector interno por conversa) |
| `recursos/anexos.mjs` | Cópia das imagens enviadas, para a miniatura na mensagem |
| `recursos/lixeira.mjs` | Apagar conversa (ver "Detalhes do SDK"), restaurar e apagar de vez |
| `recursos/atualizacao.mjs` + `voltar-versao.mjs` | O Muse muda o próprio código numa "oficina", instala com clique e permite voltar |
| `chave.mjs` | Quem pode entrar: a chave da pasta de dados e as fichas de entrada |
| `public/base.js` | Funções e estado compartilhados, menus |
| `public/transcript.js` | A conversa: mensagens, ferramentas, aprovações, tarefas |
| `public/composer.js` | Caixa de mensagem: anexos, `/`, `@`, sugestão, voz, fila |
| `public/panel.js` | Painel lateral com abas, detalhes e alterações |
| `public/markdown.js` | Markdown que monta nós do DOM, sem `innerHTML` |
| `public/extensoes.js` | Encaixes dos recursos: páginas, painéis, comandos, atalhos |
| `recursos/*.mjs` + `public/recursos/` | Um recurso por arquivo: terminal, arquivos, navegador, conectores, biblioteca, conversas (plano, ramificar, paralela, worktrees), tarefas e rotinas, voz ao vivo, acabamento (ver `docs/recursos.md`) |
| `programa/` | Janela própria (Electron), ícone perto do relógio e montagem do `.exe` (`docs/programa.md`) |
| `mcp/muse-mcp.mjs` | Conector MCP: o Claude delega tarefas ao Muse (`docs/mcp.md`). Nunca aprova nem muda modo |
| `testes/` | `npm test`; um arquivo por parte, com Edge sem tela |
| `checar-aprovacao.mjs` | Teste com o Muse real: comandos só rodam depois de perguntar |
| `instalar.ps1`, `Muse Web.cmd` | Instalação, atalho e abertura no Windows |

Fluxo de uma mudança: o SDK emite um evento, `LiveSession` marca o item como alterado e, a cada 60 ms, manda ao navegador o **item inteiro** (não o pedaço novo) com um número de revisão (`rev`). O navegador ignora revisões antigas. Por isso repetir ou perder um pedaço não corrompe a tela.

## Regras que não podem ser quebradas

**Aprovações**

- Toda conversa nova começa, e toda conversa retomada volta, no perfil `:ask-me` (`HUMAN_REVIEW` em `muse.mjs`). O perfil padrão do Muse, `:auto-review`, deixa um modelo aprovar comandos no lugar da pessoa, **mesmo** com o modo `promptUnmatched`.
- Só o `:ask-me` não basta: ele começa em `onRequest`, que roda comandos isolados sem perguntar. É a soma `:ask-me` + `promptUnmatched` que faz perguntar.
- Não use `MUSE_DISABLE_APPROVAL_JUDGE`. Com ela o Muse se recusa a abrir conversas criadas no terminal ("permission profile ':auto-review' cannot be used").
- "Ignorar permissões" (`allowAll` + perfil `:unrestricted`) existe a pedido do dono do projeto. Nunca é o padrão, não é lembrado, e a tela pede confirmação antes. Não acrescente outro caminho para ligá-lo.
- O perfil só muda ao retomar: `#changeAccess` solta a conversa (`leave`), espera `session/leaveCompleted` e retoma. Sem a confirmação, o modo não muda. Só `allowAll`, sem o perfil, não pergunta mas continua bloqueando o que sai da pasta.
- Em todos os modos, menos o Modo plano, o Muse altera arquivos **dentro** da pasta do projeto sem perguntar. A tela avisa isso; não prometa o contrário.
- O Modo plano e a conversa paralela usam `:read-only` num segundo `muse serve --disable-shell --disable-write`: só o perfil não basta, um comando aprovado para sair do isolamento ainda gravava. Pedidos que não sejam de leitura ou rede são recusados sozinhos. Ao sair, a conversa é retomada em `:ask-me`.
- Mexeu em aprovação, retomada ou versão do SDK: rode `npm run checar-aprovacao`.

**O Muse usando o programa**

- Vê tudo (segredos mascarados); faz sozinho só o que é inofensivo e reversível (abrir telas, renomear, fixar, tema).
- Conector, plugin, rotina, liberar pasta e mudar o código: só com o clique da pessoa num cartão que mostra tudo o que será feito. Nunca existe ferramenta para mudar permissão, aprovar pedido, ver senha ou apagar conversa.
- Apagar conversa é só pela tela, com confirmação; vai para `~/.muse-web/lixeira`.
- O conector interno não recebe o cookie: usa um segredo por conversa que só vale nas rotas dele.
- O Muse só liga conectores em pasta confiável. "Liberar nesta pasta" também liga o `.mcp.json` e o `.muse/hooks.json` dela; o cartão diz isso.
- Instalar mudança de código: testa numa porta à parte, guarda a versão anterior e nunca toca em `programa/`, `package.json`, instaladores nem `voltar-versao.mjs`.

**Segurança**

- O servidor escuta só em `127.0.0.1`. Quem alcança a porta comanda o Muse no computador, então não exponha na rede sem criar autenticação de verdade.
- O terminal embutido e os conectores dão controle do computador: só podem existir atrás dessas checagens, e `GET` nunca cria nem digita nada. Caminhos de arquivo ficam presos à pasta do projeto (`realpath`; junções contam). Página de projeto nunca roda na origem do Muse Web.
- `GET /` nunca entrega o cookie. Só `/entrar`, com uma ficha curta feita com a chave de `~/.muse-web/chave` (`chave.mjs`). Antes de mandar ficha ou cookie a uma porta, confira a prova (`isMine`): outra conta do computador pode estar nela.
- Outra porta em `127.0.0.1` recebe o mesmo cookie: por isso a checagem de `Sec-Fetch-Site`, e a prévia do navegador usa quadro `credentialless`.
- Mantenha as checagens de `Host`, `Origin` e cookie em `server.mjs`: elas impedem que outro site aberto no navegador use o Muse.
- O programa em Electron não dá à página nenhum acesso ao computador: sem `nodeIntegration`, sem `preload`, com `sandbox`.
- Texto do modelo e de arquivos nunca entra por `innerHTML`. Comandos em pedidos de aprovação passam por `reveal()`, que mostra caracteres invisíveis.

## Detalhes do SDK que já custaram tempo

- `model/complete` não serve para a sugestão: o modelo gasta todo o limite de saída só pensando. Ela usa `muse exec` numa pasta vazia, sem ferramentas e sem gravar histórico.
- No Windows o Muse não renomeia conversas (`session/rename`); os nomes ficam em `conversas.json`.
- Numa conversa retomada o Muse não devolve tarefas nem raciocínio; as tarefas são lidas do último `write_todos` do histórico.
- Ao retomar, o histórico **não** entra em `session.fold`: vem em `session.opening.result.history` e é somado em `LiveSession.view()`.
- Depois da resposta final, o turno continua ativo por tarefas internas. "Terminou" para a pessoa é `foregroundCompleted`.
- Um comando com `|` ou `;` é aprovado em partes: o mesmo pedido volta com outro `sourceIndex`.
- O Windows às vezes devolve caminhos com `\\?\` na frente; `plainPath()` limpa.
- `usage/read` vem vazio até o `serve` ver uma resposta; `muse usage --json` consulta sem gastar mensagem.
- `muse voice transcribe` leva quase o tempo do próprio áudio. Por isso o ditado de reserva (`composer.js`) corta a fala em trechos nas pausas.
- O ditado palavra por palavra só existe no terminal do Muse: `recursos/voz-ao-vivo.mjs` abre um Muse escondido, aperta Alt+V e lê a caixa (nunca Enter). Depende do desenho da tela; se mudar numa versão nova, volta ao ditado em trechos. `TBH_VOICE_FAKE=stream` dá voz falsa sem rede.
- `session/fork` e `session/sideChat` não aceitam perfil: é preciso soltar a conversa e retomar com ele.
- O Muse só lê `AGENTS.md`/`CLAUDE.md` do projeto em pasta que ele considera confiável (abrir `muse` nela e confirmar). Havendo os dois, lê só o `AGENTS.md`.
- A saída do PowerShell vem como JSON, com o texto em `output`.
- O `muse serve` lê os conectores **uma vez, quando liga**: nem conversa nova relê. Por isso `MuseHub.refreshConnectors()` liga um Muse novo depois de cada mudança, e a conversa aberta passa para ele na próxima mensagem (volta perguntando).
- `muse mcp login` guarda o registro da primeira tentativa, preso à porta daquela vez, e na seguinte usa outra porta: o Supabase responde `redirect_uri not allowed`. Antes de entrar, a tela roda `muse mcp logout`, que apaga o registro.
- Mesmo assim o Supabase não entra pelo navegador no Muse 1.5.5: a troca do código exige `client_secret`, que o Muse não manda (`HTTP 422`, depois de a página dizer "Authorization received"). Use uma chave de acesso no conector.
- Host com `--no-session-log` não aceita perfil de permissão.
- No Windows, o isolamento do Muse (`muse-sbx-*`, grupo `MuseSandboxUsers`) recebe acesso à pasta inteira do usuário. Arquivo secreto precisa sair da herança (`onlyMine` em `chave.mjs`). Conferido no 1.5.5: o comando isolado não lê a chave.
- Uma conversa aberta no terminal não abre aqui ao mesmo tempo (`sessionInUse`).
- O Muse não tem como apagar conversa. Cada uma é uma pasta em `~/.local/share/muse/sessions/AAAA/MM/DD/<id>`; tirando a pasta, ele a remove do próprio índice em meio segundo, e devolvendo ela volta. Conferido no 1.5.5: numa versão nova, rode `node --test testes/lixeira.test.mjs`. Conversa carregada trava a pasta: é preciso soltar antes.
- O Muse não guarda as imagens enviadas (nem o registro da conversa tem os bytes): só o tipo. A Musa fica com uma cópia em `~/.muse-web/anexos/<conversa>` (`recursos/anexos.mjs`); mensagens enviadas antes de 24/12/2026 não têm miniatura.
- `muse serve --no-session-log` (o modo echo do servidor) não lista conversas gravadas.

## Testar

- **Tudo de uma vez:** `npm test` (Muse em modo echo e um Edge sem tela; `testes/apoio.mjs`).
- **Sem gastar uso:** `MUSE_WEB_PROVIDER=echo` faz o Muse só repetir a mensagem. Serve para a tela, não para aprovações.
- **Com o Muse real:** `npm run checar-aprovacao` gasta poucas mensagens curtas e leva menos de um minuto. Ele recusa os pedidos, então nada é executado.
- Use pasta vazia e `MUSE_WEB_DATA` e `PORT` próprios, para não mexer na lista de projetos de quem usa.
- Abrir uma conversa muda o perfil dela para `:ask-me` e grava isso no Muse. Não abra conversas reais da pessoa só para testar.

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| "Não consegui iniciar o Muse Code" | Conferir `muse --version`; se o programa estiver em outro lugar, definir `MUSE_BIN` |
| "O Muse Code não está conectado" | Rodar `muse login` |
| "Esta conversa está aberta em outro lugar" | Fechar a conversa no terminal |
| "A Musa foi reiniciada" ou "Esta página não tem acesso" | Fechar e abrir pelo atalho |
| Atalho não abre | Rodar `instalar.ps1` de novo |

## Ainda não tem

Uso pelo celular ou por outro computador, colorir código no editor, criar, renomear e apagar arquivos pelo painel.
