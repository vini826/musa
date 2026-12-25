// O microfone liga o ditado ao vivo e o texto vai para a caixa. Usa a voz falsa do próprio Muse, sem rede
// (o programa escondido é levado a um endereço que não existe): nada do microfone sai do computador.
// Precisa do Muse Code instalado.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openBrowser, startApp } from "./apoio.mjs";

const NOWHERE = "http://127.0.0.1:9";
let app;
let browser;

before(async () => {
  app = await startApp({
    port: 4395,
    env: {
      XDG_DATA_HOME: process.env.XDG_DATA_HOME, TBH_VOICE_FAKE: "stream", TBH_VOICE_FAKE_AUDIO: "loud:2500,quiet:2000", TBH_VOICE_ASR_ENDPOINT: "ws://127.0.0.1:9/asr",
      TBH_VOICE_ASR_PROXY: NOWHERE, HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, ALL_PROXY: NOWHERE,
    },
  });
  browser = await openBrowser(app.url);
});

after(async () => {
  await browser?.close();
  await app?.stop();
});

const heard = "document.querySelector('#rec-text').textContent";
const box = "document.querySelector('#input').value";

test("o texto aparece enquanto grava e vai para a caixa ao parar", async () => {
  await browser.waitFor("document.querySelector('#mic')");
  await browser.click("#mic");
  await browser.waitFor(`${heard}.includes('add tests for')`, 20_000);
  await browser.click("#mic");
  await browser.waitFor(`${box}.includes('add tests for voice thing')`, 30_000);
  assert.equal(await browser.evaluate("document.querySelector('#recording').hidden"), true);
});

test("a segunda gravação não repete a primeira, e Esc cancela", async () => {
  await browser.evaluate("document.querySelector('#input').value = ''");
  await browser.click("#mic");
  await browser.waitFor(`${heard}.includes('add tests')`, 20_000);
  assert.equal(await browser.evaluate(`${heard}.split('add tests').length - 1`), 1);
  await browser.evaluate("document.querySelector('#input').focus()");
  await browser.press("Escape");
  await browser.waitFor("document.querySelector('#recording').hidden");
  assert.equal(await browser.evaluate(box), "");
});
