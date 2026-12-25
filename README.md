# Musa

Programa em português para usar o **Muse Code** (o agente de programação da Meta que roda no terminal) numa janela: conversas por projeto, pedidos de aprovação, arquivos alterados, terminal, voz e mais.

Projeto independente e não oficial, **sem vínculo com a Meta nem com a Anthropic**. Por dentro, pastas, variáveis e alguns textos ainda usam o nome antigo, "Muse Web".

## O que você precisa

- Windows 10 ou 11.
- [Node.js](https://nodejs.org) 20 ou mais novo: `winget install OpenJS.NodeJS.LTS`.
- Git: `winget install Git.Git`.
- **Muse Code, com a sua própria conta.** No PowerShell, `irm https://dev.meta.ai/install.ps1 | iex` (instalador oficial da Meta) e depois `muse login`. O que você usar conta no limite do seu plano.
- Para falar pelo microfone (opcional): `winget install Gyan.FFmpeg.Essentials`.

Depois de instalar qualquer um deles, abra um terminal novo.

## Instalar

```powershell
git clone https://github.com/vini826/musa.git
cd musa
powershell -ExecutionPolicy Bypass -File programa\instalar.ps1
```

Cria o atalho **Musa** na área de trabalho. Baixa cerca de 400 MB.

Depois, confirme que o Muse pergunta antes de rodar comandos (gasta algumas mensagens curtas; o esperado são linhas começando com `OK`):

```powershell
npm ci
npm run checar-aprovacao
```

**Versão no navegador**, mais leve: `powershell -ExecutionPolicy Bypass -File instalar.ps1` cria o atalho **Muse Web**. Ela fica numa janela minimizada com o mesmo nome; feche essa janela para encerrar. Use uma versão de cada vez.

**macOS e Linux:** o código foi escrito para funcionar, mas **nunca foi testado** neles. Não há instalador: `npm ci` e `npm start`.

**Atualizar:** feche o programa, rode `git pull` e o instalador de novo.

## O que tem

- **Conversas por projeto** na barra da esquerda: procurar, fixar, renomear, arquivar e apagar.
- **Caixa de mensagem:** imagens, `/` para comandos e habilidades, `@` para arquivos do projeto e microfone (`Alt+V`).
- **Sugestão em cinza** da próxima mensagem; `Tab` aceita.
- **Enquanto o Muse trabalha:** `Enter` manda um recado agora, `Ctrl+Enter` põe na fila, `Esc` para.
- **Painéis:** alterações (Git), detalhes, arquivos com editor, navegador para o seu site local e terminal.
- **Modo plano**, ramificar conversa, conversa paralela e cópias separadas do projeto (worktrees).
- **Tarefas em segundo plano**, **rotinas** agendadas, **conectores e plugins**.
- **Claude delega ao Muse:** conector MCP para o Claude passar tarefas ([docs/mcp.md](docs/mcp.md)). Quem aprova os comandos continua sendo você.

## O que o Muse faz sem perguntar

Leia antes de usar.

- **Arquivos dentro da pasta do projeto:** cria e altera sem pedir aprovação, em todos os modos menos o Modo plano. Use Git para poder desfazer.
- **Comandos:** no modo padrão, "Perguntar antes de comandos", cada comando sem regra salva espera sua resposta. "Permitir sempre" salva uma regra para aquele projeto.
- **"Perguntar só ao sair da pasta":** roda comandos isolados na pasta sem perguntar.
- **"Ignorar permissões":** roda qualquer comando e mexe em qualquer pasta do computador, com internet, sem perguntar. Um comando errado pode apagar coisas sem volta. A tela pede confirmação ao escolher.

O Muse Code normalmente deixa um modelo aprovar comandos no seu lugar. A Musa usa o perfil `:ask-me`, em que só você aprova. Abrir aqui uma conversa do terminal também a passa para esse perfil.

## O que gasta uso

Além das conversas, a **sugestão em cinza** faz uma pergunta avulsa ao Muse depois de cada resposta, de uns 22 mil tokens. Desligue no botão `+` da caixa de mensagem.

## Segurança

Quem usa o programa comanda o seu computador. Por isso:

- O servidor escuta só neste computador e recusa pedidos de outros sites.
- Abrir o endereço no navegador **não dá acesso**. O atalho entra com uma chave guardada em `%USERPROFILE%\.muse-web\chave`, que outra conta comum do mesmo computador não lê, nem o usuário isolado em que o Muse roda comandos. Não mande esse arquivo para ninguém.
- **Não exponha a porta na rede nem na internet.**

O que isso **não** protege:

- Programas que rodam na sua própria conta (e o administrador do computador) conseguem ler a chave. Um comando que você aprova para rodar fora do isolamento do Muse roda na sua conta.
- O Muse pode mudar o código do próprio programa. Só instala com o seu clique, mas instalar é rodar código novo no computador: leia as mudanças no cartão.
- Numa pasta que você liberar, o `.mcp.json` e o `.muse/hooks.json` dela rodam sem perguntar.
- A prévia do navegador abre endereços deste computador (`localhost`) sem pedir clique.

Ninguém de fora fez auditoria de segurança deste projeto.

## Estado do projeto

Testado em Windows 11, com Node 24 e Muse Code 1.5.5. Ainda **não foram testados de verdade**: voz com microfone, avisos do Windows, entrada num conector com login, loja de plugins. Uma versão nova do Muse Code pode quebrar partes do programa.

## Configuração (opcional)

| Variável | Para quê |
|---|---|
| `PORT` | Porta fixa (padrão: 4317 ou a próxima livre) |
| `MUSE_BIN` | Caminho do programa do Muse, se não for encontrado |
| `MUSE_WEB_DATA` | Pasta dos dados do programa (padrão: `.muse-web` na pasta do usuário) |
| `MUSE_WEB_TAB` | Abrir numa aba do navegador em vez de janela própria |
| `MUSE_WEB_PROVIDER=echo` | Testar a interface sem gastar uso |

## Para quem for mexer no código

Sem framework e sem etapa de build. O mapa do código e as regras estão no [CLAUDE.md](CLAUDE.md); como acrescentar um recurso, em [docs/recursos.md](docs/recursos.md). `npm test` roda os testes.

## Licença

[MIT](LICENSE): pode usar, copiar e modificar, sem garantia.
