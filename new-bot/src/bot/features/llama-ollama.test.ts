import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestBot, photoSizes } from "./llama-test-bot.js";

test("without both new settings the bot still answers through Ollama", async (t) => {
  const bot = await createTestBot(
    t,
    { LLM_URL: "http://llm.test:8080" },
    () => ({ message: { content: "Одна мысль. ".repeat(60) } }),
  );

  await bot.say("Аня", "всем привет");
  await bot.say("Боря", "гуф ты тут?");
  await bot.settled(1);
  await bot.say("Аня", undefined, {
    photo: photoSizes("cat"),
    caption: "гуф что тут?",
  });
  await bot.say("Боря", "гуф а сейчас?");
  await bot.settled(2);

  assert.equal(bot.requests.length, 2);
  const [first, second] = bot.requests;
  assert.equal(first.url, "http://ollama.test/api/chat");
  assert.equal(first.key, "Bearer old-key");
  assert.match(first.body.messages[0].content, /не длиннее 300 символов/);
  // Прежний порядок: каждый раз один вопрос со свежей историей
  assert.equal(second.body.messages.length, first.body.messages.length);
  assert.match(
    second.body.messages.at(-1).content,
    /всем привет[\S\s]*Гуфовский[\S\s]*Одна мысль/,
  );
  assert.doesNotMatch(JSON.stringify(second.body), /фото|что тут/);
  assert.ok(bot.sent[0].text.length <= 300);
});
