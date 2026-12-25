# Como acrescentar um recurso

Cada recurso fica em arquivos próprios, para várias pessoas (ou agentes) trabalharem ao mesmo tempo sem mexer no mesmo código.

| Onde | O quê |
|---|---|
| `recursos/<nome>.mjs` | Rotas no servidor (opcional) |
| `public/recursos/<nome>.js` | Interface (opcional) |
| `public/recursos/<nome>.css` | Estilo (opcional, carregado junto do `.js`) |
| `testes/<nome>.test.mjs` | Teste |

Nomes só com letras minúsculas, números e hífen.

## Servidor

```js
export default function (context) {
  // context: { hub, UserError, rootFor, sse, data, url, emit }
  return {
    routes: {
      "GET /api/<nome>/lista": async (_, query) => ({ itens: [] }),
      "POST /api/<nome>/criar": async (body) => ({}),
    },
    raw: { "GET /api/<nome>/fluxo": (req, res, query) => { const s = context.sse(res); s.send({ oi: 1 }); s.onClose(() => {}); } },
    large: ["POST /api/<nome>/salvar"], // aceita corpo de até 40 MB
    static: {}, // "/vendor/x.js": [caminho completo, tipo]
    close: async () => {}, // ao encerrar o programa
  };
}
```

- `context.rootFor(query)` devolve a pasta de uma conversa aberta (`sessionId`) ou de um projeto da lista (`project`). **Nunca** aceite um caminho de pasta solto vindo do navegador.
- `context.hub`: `client()` (cliente do SDK, `client.request(metodo, params)`), `session(id)`, `view(id)`, `start()`, `open()`, `send()`, `observe(listener)`.
- `context.data`: pasta de dados do programa (`~/.muse-web`). `context.emit({ type: "<nome>:algo" })` avisa o navegador.
- Erro para a pessoa: `throw new context.UserError("Mensagem em português.", 400)`.
- `context.route("POST /api/...", corpo, query)` chama outra rota por dentro, com as mesmas conferências.
- `internal: { "/api/<nome>/interno": async (corpo, cabecalhoAuthorization) => ({}) }` é uma rota **sem cookie**, só para um programa deste computador com segredo próprio (o navegador é recusado). A rota confere o segredo.

## O Muse usando o programa

`recursos/programa.mjs` entrega a cada conversa o conector `mcp/programa-mcp.mjs` (um nome e um segredo por conversa).

- Ferramentas: `ver`, `abrir`, `organizar_conversa`, `aparencia` (na hora) e `pedir_conector`, `pedir_plugin`, `pedir_rotina` (viram cartão; só o clique, com o cookie, executa). No Modo plano e na conversa paralela, só `ver` e `abrir`.
- Só elas passam sem pedido de aprovação. Não há ferramenta para mudar modo de permissão, responder pedidos, ver senhas ou apagar conversas.
- **Recurso novo que o Muse deva conhecer:** acrescente uma linha no catálogo (`CATALOG`, em `recursos/programa.mjs`).
- **Pastas:** o Muse só liga conectores em pasta confiável. Sem mexer na configuração dele, a pasta que a pessoa libera (ou a de "Nenhuma pasta") roda num `muse serve --trust-workspace`. A liberação fica em `programa.json` e cai se a pasta mudar o que roda sozinho.
- **O que isso não protege:** um Muse que já roda comandos (aprovados ou em "Ignorar permissões") alcança o servidor local como qualquer programa do computador, inclusive os cartões. Numa pasta liberada, os conectores e ganchos dela rodam sem perguntar.

## Interface

```js
export default function (ui) {
  ui.addPage({ id: "nome", label: "Nome", icon: "folder", render: (container) => {} }); // item na barra lateral
  ui.addPanel({ id: "nome", label: "Nome", icon: "details", render: (body) => {}, wide: false }); // aba do painel da direita
  ui.drawer(); // faixa embaixo da conversa
  ui.addCommand({ name: "x", hint: "...", run: () => {} }); // "/x"
  ui.addPlusItem({ label: "...", run: () => {} }); // menu "+"
  ui.addTitleMenuItem((sessionId) => ({ label: "...", run: () => {} }));
  ui.addSessionMenuItem((session) => ({ label: "...", run: () => {} }));
  ui.addShortcut({ ctrl: true, code: "Backquote", run: () => {}, label: "aparece na ajuda" });
  ui.on("nome:algo", (message) => {}); // "session" recebe { sessionId, meta, items } de toda conversa aberta
  ui.onChange(() => {});
}
```

`ui` também traz: `h`, `icon`, `addIcon(nome, caminhoSvg)`, `api`, `attempt`, `banner`, `menu`, `onRightClick(item, âncora, () => entradas)`, `store`, `reveal`, `state`, `folder()`, `where()`, `send({ text })`, `newConversation(pasta)`, `openSession(id)`, `refresh()`, `insertText`, `setText`, `openPanel(id)`, `closePanel()`, `badgePanel(id, ligado)`, `openPage(id)`, `closePage()`, `openSettings(secao)`, `closeWindows()`, `pendingNote()`.

- **Painel:** um só, com abas. `openPanel(id)` abre a aba (ou fecha o painel, se ela já está na tela); `render` roda de novo quando a aba volta, então o que precisa durar fica fora do `body`. `badgePanel` põe um ponto na aba e no botão do topo.
- **Configurações:** ficam em `public/recursos/configuracoes.js`; opção nova entra na lista `SETTINGS`.
- **Pedido do Muse:** nenhuma janela pode escondê-lo. Janela nova entra em `closeWindows` (`public/app.js`) e mostra `pendingNote()` quando abre.

## Regras

- Português do Brasil, linguagem simples.
- Texto do Muse, de arquivos ou de programas nunca entra por `innerHTML`.
- `GET` não muda nada. O que muda é `POST` com JSON.
- O servidor escuta só em `127.0.0.1`. Não relaxe as checagens de `Host`, `Origin` e cookie.
- Sem etapa de build. Dependência nova só quando não houver como fazer sem.

## Testar

`testes/apoio.mjs` sobe um Muse Web de teste (modo echo, dados à parte) e um Edge sem tela só dele:

```js
const app = await startApp({ port: 4401 });        // app.url, app.api(rota, corpo), app.log()
const browser = await openBrowser(app.url);        // evaluate, waitFor, click, type, press, screenshot, errors
```

`npm test` roda todos. No modo echo o Muse só repete a mensagem e não grava a conversa.
