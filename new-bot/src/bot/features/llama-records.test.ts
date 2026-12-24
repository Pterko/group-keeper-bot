import assert from "node:assert/strict";
import { test } from "node:test";
import { AxiosError } from "axios";
import { createTestBot } from "./llama-test-bot.js";

const RAND_SAY_CHAT = { id: -1001347524115, type: "supergroup", title: "Чат" };

test("every request is recorded, texts apart from numbers", async (t) => {
  let answer: () => unknown = () => ({});
  const bot = await createTestBot(
    t,
    {
      LLM_URL: "http://llm.test:8080",
      LLM_KEY: "new-key",
      CF_ACCOUNT_ID: "acc",
      CF_AI_TOKEN: "cf-key",
    },
    () => answer(),
  );
  const { llamaLoad } = await import("./llama.js");
  const reply = () => ({
    choices: [{ message: { content: "Привет." } }],
    usage: { total_tokens: 30_000 },
    timings: {
      cache_n: 2000,
      prompt_n: 400,
      prompt_per_second: 400,
      predicted_n: 40,
      predicted_per_second: 20,
    },
  });

  // Два вопроса сразу: второй ждёт первого
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async () => {
    await gate;
    return reply();
  };
  await bot.say("Аня", "гуф секретный вопрос");
  await bot.say("Боря", "гуф и ты здесь?");
  assert.equal(llamaLoad().unanswered, 2);
  assert.ok(llamaLoad().oldestAskedAt);
  await new Promise((resolve) => {
    setTimeout(resolve, 40);
  });
  release();
  await bot.settled(2);
  assert.deepEqual(llamaLoad(), {
    unanswered: 0,
    oldestAskedAt: undefined,
  });

  const [first, second] = bot.records;
  assert.equal(first.kind, "text");
  assert.equal(first.own, false);
  assert.equal(first.chatId, 7);
  assert.equal(first.chatTitle, "test");
  assert.equal(first.userName, "Аня");
  assert.equal(first.readMs, 1000);
  assert.equal(first.writeMs, 2000);
  assert.equal(first.cachedTokens, 2000);
  assert.equal(first.newDialog, true);
  assert.equal(first.fail, undefined);
  assert.ok(first.modelMs >= 30);
  assert.equal(second.newDialog, false);
  assert.equal(second.trimmed, true);
  assert.ok(second.startedAt - second.askedAt >= 30);
  assert.ok(second.modelMs < 30, "время первого запроса сюда не попадает");

  // Тексты только в отдельной записи с тем же номером
  assert.doesNotMatch(JSON.stringify(bot.records), /секретный|Привет/);
  assert.equal(bot.texts[0].question, "гуф секретный вопрос");
  assert.equal(bot.texts[0].answer, "Привет.");
  assert.equal(bot.texts[0]._id, first._id);

  // Рисование не вышло
  answer = () => ({
    choices: [
      {
        message: {
          content: "",
          tool_calls: [
            {
              function: {
                name: "draw_picture",
                arguments: JSON.stringify({ description: "сбой", caption: "" }),
              },
            },
          ],
        },
      },
    ],
  });
  await bot.say("Аня", "гуф нарисуй сбой");
  await bot.settled(3);
  assert.equal(bot.records[2].kind, "draw");
  assert.equal(bot.records[2].drawProblem, "failed");
  assert.equal(bot.records[2].picture, false);
  assert.deepEqual(bot.texts[2].tools, ["рисунок: сбой"]);

  // Модель не отвечает
  answer = () => {
    throw new AxiosError("connect", "ECONNREFUSED");
  };
  await bot.say("Аня", "гуф ау");
  await bot.settled(4);
  assert.equal(bot.records[3].fail, "unreachable");
  assert.equal(llamaLoad().unanswered, 0);

  // Бот вставил слово сам: это не вопрос того, чьё сообщение он выбрал
  answer = reply;
  const random = t.mock.method(Math, "random", () => 0);
  await bot.say("Аня", "просто болтаем", { chat: RAND_SAY_CHAT });
  assert.equal(llamaLoad().unanswered, 0, "свою реплику никто не ждёт");
  await bot.settled(5);
  assert.equal(bot.records[4].own, true);
  assert.equal(bot.records[4].userId, undefined);
  assert.equal(bot.records[4].userName, undefined);

  // А команда остаётся вопросом человека
  random.mock.restore();
  await bot.say("Боря", "гуфовский скажи что-нибудь", { chat: RAND_SAY_CHAT });
  await bot.settled(6);
  assert.equal(bot.records[5].own, false);
  assert.equal(bot.records[5].userName, "Боря");

  // База недоступна: ответ всё равно уходит, в лог не попадает текст
  const { llmTextModel } = await import("#root/models/llmRecords.js");
  t.mock.method(llmTextModel, "create", (async () => {
    throw new Error("секретный");
  }) as any);
  await bot.say("Аня", "гуф ещё раз");
  await bot.settled(7);
  assert.equal(bot.sent.length, 7);
});
