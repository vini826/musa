// Imagem enviada aparece na mensagem, como miniatura, e amplia no clique.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { openBrowser, startApp, tempFolder } from "./apoio.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYEJRAAAFyECAh9xbXMAAAAASUVORK5CYII=";
const IMAGE = { mediaType: "image/png", data: PNG };

describe("imagens enviadas", () => {
  let app;
  let browser;
  let project;
  let sessionId;

  const messages = async () => (await app.api("session/open", { sessionId })).items.filter((i) => i.kind === "userMessage");
  const until = async (read, ok) => {
    for (let i = 0; i < 100; i += 1) {
      const value = await read();
      if (ok(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Não aconteceu.");
  };

  before(async () => {
    project = await tempFolder("imagens");
    app = await startApp({ port: 4591 });
    ({ sessionId } = await app.api("session/start", { workspaceRoot: project.folder, text: "olha isso", images: [IMAGE, IMAGE] }));
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    await project.remove();
  });

  test("a mensagem leva os endereços das imagens e perde o aviso escrito", async () => {
    const [message] = await until(messages, (list) => list[0]?.pictures?.length === 2);
    assert.equal(message.displayText ?? message.text, "olha isso");
    const image = await fetch(`${app.url}${message.pictures[0]}`, { headers: { cookie: app.cookie } });
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(PNG, "base64"));
    const titles = (await app.api("session/open", { sessionId })).meta.title;
    assert.ok(!titles?.includes("anexada"), titles);
  });

  test("sem o cookie, ou com endereço inventado, nada é entregue", async () => {
    const [message] = await messages();
    assert.equal((await fetch(`${app.url}${message.pictures[0]}`)).status, 403);
    for (const query of [`conversa=${sessionId}&arquivo=index.json`, `conversa=..&arquivo=0123456789abcdef.png`, `conversa=${sessionId}&arquivo=../../x.png`]) {
      assert.equal((await fetch(`${app.url}/api/anexo?${query}`, { headers: { cookie: app.cookie } })).status, 400, query);
    }
  });

  test("cada mensagem fica com as suas imagens; só imagem não vira balão vazio", async () => {
    await app.api("session/send", { sessionId, text: "", images: [IMAGE] });
    const list = await until(messages, (found) => found[1]?.pictures?.length === 1);
    assert.equal(list[0].pictures.length, 2);

    browser = await openBrowser(`${app.url}/#${sessionId}`);
    await browser.waitFor(`document.querySelectorAll("#transcript .user-picture").length === 3`);
    await browser.waitFor(`[...document.querySelectorAll("#transcript .user-picture img")].every((i) => i.complete && i.naturalWidth === 2)`);
    assert.equal(await browser.evaluate(`document.querySelectorAll("#transcript .msg.mine .user").length`), 1);
    await browser.click("#transcript .user-picture");
    await browser.waitFor(`Boolean(document.querySelector("dialog.picture-zoom[open] img"))`);
    await browser.press("Escape");
    await browser.waitFor(`!document.querySelector("dialog.picture-zoom")`);
    assert.deepEqual(browser.errors, []);
  });
});
