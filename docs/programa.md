# A Musa como programa

A mesma tela da versão web, numa janela própria do Windows (Electron), sem o Edge e sem a janela preta minimizada. O código fica em `programa/`.

## Instalar ou atualizar

    powershell -ExecutionPolicy Bypass -File programa\instalar.ps1

Baixa o Electron, monta o `Musa.exe` em `%USERPROFILE%\.muse-web\programa` (uns 400 MB) e cria o atalho **Musa** na área de trabalho. Se o programa estiver aberto, o instalador pede para ele sair. Continua precisando do Node.js e do Muse Code.

A versão web, em `.muse-web\app`, não é tocada: ela é a reserva. As duas usam as mesmas conversas e projetos, mas **uma de cada vez**. Com a web aberta, o programa pede para fechá-la.

## Como se comporta

- **X da janela:** esconde. O programa continua perto do relógio, para tarefas, rotinas e o Claude não pararem.
- **Sair:** botão direito no ícone perto do relógio.
- **Botão direito:** em texto, recortar, copiar, colar e corrigir palavra; em conversas, projetos e arquivos, as ações de cada um.
- **Links** abrem no navegador normal.
- **Zoom:** `Ctrl` com `+`, `-` e `0`. Não há recarregar (`F5`) nem ferramentas de desenvolvedor.

## Como funciona

| Arquivo | Papel |
|---|---|
| `programa/main.mjs` | Janela, ícone perto do relógio, permissões, links, saída |
| `programa/servidor.mjs` | Liga o `server.mjs` com o Node do computador e encerra junto |
| `programa/menu.mjs` | Itens do menu do botão direito em texto, links e imagens |
| `programa/montar.mjs` | Monta o `.exe`, com nome e ícone, e a cópia do servidor |

- O programa e o servidor conversam por um canal (`process.send`). Quando o canal cai, até por falha do programa, o servidor encerra o Muse e sai.
- O servidor roda no Node normal, não no do Electron: `ELECTRON_RUN_AS_NODE` passaria para o terminal embutido e atrapalharia outros programas.
- O menu do botão direito de itens da tela é da página (`onRightClick` em `public/base.js`) e vale também na versão web.
- Dados próprios (tamanho da janela, preferências da tela, `servidor.log`) ficam em `.muse-web\programa-dados`.
- `--oculto` abre só perto do relógio; `--sair` pede para o programa aberto encerrar.

## Regras

- A página não ganha acesso ao computador: sem `nodeIntegration`, com `sandbox` e sem `preload`. Tudo continua passando pelas checagens do `server.mjs`.
- Só a tela do Muse Web usa microfone, avisos e área de transferência. O site em teste, no painel, não.
- `openExternal` só recebe `http`, `https` e `mailto`.
- **Atualize o Electron de vez em quando** (`npm install electron@latest --save-exact` em `programa/`, `npm test` e o instalador): ele traz um navegador embutido, que não se atualiza sozinho.

## Cuidados que custaram tempo

- `await app.whenReady()` no nível principal de um módulo trava o Electron: ele só fica pronto depois de carregar o arquivo.
- Esperar o fim do servidor pelo evento `close` trava a saída; use `exit`.
- Avisos do Windows exigem um atalho no menu Iniciar com o mesmo identificador do programa. O próprio programa cria.
