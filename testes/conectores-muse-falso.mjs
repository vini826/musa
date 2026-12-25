// `muse` de mentira, só para a entrada por OAuth: a de verdade abriria o navegador de quem está usando o
// computador e guardaria uma credencial. O estado fica no arquivo apontado por MUSE_FALSO_ESTADO.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const state = process.env.MUSE_FALSO_ESTADO;
const logged = () => existsSync(state) && readFileSync(state, "utf8") === "sim";
const [group, action] = process.argv.slice(2);
if (action !== "list") appendFileSync(`${state}.comandos`, `${action}\n`);

if (group === "mcp" && action === "list") {
  console.log(JSON.stringify({
    servers: [{
      name: "servico", enabled: true, source: "user", url: "https://usuario:senha-secreta@exemplo.invalid/mcp?chave=segredo-da-url",
      env: {}, headers: {}, auth: logged() ? "logged-in" : "logged-out",
    }],
  }));
} else if (group === "mcp" && action === "login") {
  process.stdout.write("Open this page to authorize MCP server `servico`:\n  https://exemplo.invalid/authorize?state=abc\n\n");
  process.stdout.write("Press Enter to open it in your browser:");
  process.stdin.once("data", () => {
    // Dá tempo de a tela mostrar o link antes de "a pessoa" terminar.
    setTimeout(() => {
      writeFileSync(state, "sim");
      process.exit(0);
    }, Number(process.env.MUSE_FALSO_ESPERA ?? 1500));
  });
} else if (group === "mcp" && action === "logout") {
  writeFileSync(state, "nao");
} else {
  console.error("comando que o muse falso não conhece");
  process.exit(2);
}
