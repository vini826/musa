# O Claude passando tarefas para o Muse

Um conector (servidor MCP) para o Claude entregar tarefas de programação ao Muse e, com isso, gastar menos do seu limite do Claude. Ele roda no seu computador e não precisa instalar nada além do Node.js.

**O Muse Web precisa estar aberto** (pelo atalho **Muse Web** ou **Musa**; no programa, basta o ícone perto do relógio). O conector não abre o programa sozinho.

## Como funciona

1. Você adiciona a pasta do projeto no Muse Web (barra lateral).
2. Você pede ao Claude: "passe para o Muse: ... no projeto site".
3. A tarefa aparece no Muse Web como uma conversa chamada **Claude: ...**.
4. Se o Muse quiser rodar um comando, a conversa mostra **Aguarda você**. **Só você aprova**, na tela do Muse Web.
5. O Claude recebe a resposta final do Muse e a lista de arquivos alterados.

## Antes de registrar

Instale (ou atualize) o Muse Web com o `instalar.ps1`. Ele copia o conector para `%USERPROFILE%\.muse-web\app\mcp\muse-mcp.mjs`, que é o caminho usado abaixo. Se preferir usar direto a pasta do projeto, troque o caminho.

## Registrar no app Claude (desktop)

Vale para o bate-papo e para a aba Code do app.

1. No app, abra **Settings** (Configurações), **Developer** (Desenvolvedor), **Edit Config** (Editar configuração).
2. No arquivo que abrir (`claude_desktop_config.json`), coloque o trecho abaixo, trocando `SEU_USUARIO` pelo nome da sua pasta em `C:\Users`. Use duas barras `\\`.

```json
{
  "mcpServers": {
    "muse-web": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\SEU_USUARIO\\.muse-web\\app\\mcp\\muse-mcp.mjs"]
    }
  }
}
```

Se o arquivo já tiver outras coisas, não apague: acrescente só a parte `"muse-web": { ... }` dentro de `"mcpServers"`.

3. Feche o app por completo (também pelo ícone perto do relógio) e abra de novo.

Se o **muse-web** não aparecer depois disso, a versão do app instalada pela loja do Windows pode estar lendo o arquivo de outra pasta: `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\claude_desktop_config.json`.

## Registrar no Claude Code (terminal)

Só para quem usa o comando `claude` no terminal. No PowerShell:

```powershell
claude mcp add --transport stdio --scope user muse-web -- node "$env:USERPROFILE\.muse-web\app\mcp\muse-mcp.mjs"
```

- Conferir: `claude mcp list` (ou `/mcp` dentro do Claude Code).
- Remover: `claude mcp remove muse-web`.

## O que o Claude consegue fazer

| Ferramenta | Para quê |
|---|---|
| `listar_projetos` | Ver as pastas da lista do Muse Web |
| `criar_tarefa` | Abrir uma conversa nova com o pedido |
| `ver_andamento` | Esperar e ver como está (até 50 segundos por vez) |
| `mandar_recado` | Corrigir o rumo ou pedir a continuação |
| `parar_tarefa` | Interromper |
| `ler_resultado` | Resposta final e arquivos alterados, em formato curto |
| `listar_tarefas` | Reencontrar tarefas de outra conversa do Claude |

## Proteções e limites

O conector:

- **nunca** aprova nem recusa pedidos, não responde perguntas do Muse e não troca o modo de uma conversa;
- cria as tarefas em "Perguntar antes de comandos";
- não manda recado se você colocou a conversa em "Ignorar permissões" (ou em outro modo que pergunta menos);
- só trabalha em projetos que estão na lista; tirou o projeto da lista, ele para de alcançar as tarefas de lá;
- só alcança as conversas que ele mesmo criou, nunca as suas.

O que continua valendo, e você precisa saber:

- O Muse **altera arquivos dentro da pasta do projeto sem perguntar**, também quando quem pediu foi o Claude. Use Git no projeto para conseguir conferir e desfazer.
- O que você marcar como "Permitir sempre" ou "Permitir nesta conversa" vale para essas tarefas.
- Essas proteções são do conector. Um Claude com acesso ao terminal do computador é um programa como outro qualquer da máquina; leia o que ele pede para rodar antes de permitir.

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| "O Muse Web não está aberto" | Abrir pelo atalho e pedir de novo |
| "não está na lista de projetos" | Adicionar a pasta na barra lateral do Muse Web |
| "Recado não enviado" | Voltar a conversa para "Perguntar antes de comandos" |
| A tarefa não anda | Abrir o Muse Web: deve haver um pedido esperando você |
| O conector não conecta | Conferir o caminho no registro; rodar `node --version` |

Se o Muse Web estiver numa porta diferente das de costume (4317 a 4327), defina `MUSE_WEB_PORT` no registro: `"env": { "MUSE_WEB_PORT": "5000" }` no app, ou `--env MUSE_WEB_PORT=5000` antes de `--transport` no terminal.

A lista das tarefas criadas pelo Claude fica em `%USERPROFILE%\.muse-web\mcp-tarefas.json`.

## Testar

`node --test testes/mcp.test.mjs` conversa com o conector pelo protocolo MCP, contra um Muse Web de teste em modo echo (não gasta uso).
