import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestBot } from "./llama-test-bot.js";

const DATE = 1_700_000_000; // 15 ноября 2023, 01:13 по Москве
const guf = { id: 1, is_bot: true, first_name: "Гуфовский" };
const RAND_SAY_CHAT = { id: -1001347524115, type: "supergroup", title: "Чат" };

// Настройки читаются один раз, поэтому во всех тестах файла они одни
const ENVIRONMENT = {
  LLM_URL: "http://llm.test:8080",
  LLM_KEY: "new-key",
  CF_ACCOUNT_ID: "acc",
  CF_AI_TOKEN: "cf-key",
};

const lastText = (request: any): string => {
  const { content } = request.body.messages.at(-1);
  return typeof content === "string"
    ? content
    : content.map((part: any) => part.text ?? "").join("\n");
};
const isDecision = (body: any) =>
  body.grammar === `root ::= "ответить" | "молчать"`;
const pause = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 60);
  });

test("the bot sees replies, the date, and answers without its name when expected", async (t) => {
  let decision = "молчать";
  let isDown = false;
  const bot = await createTestBot(t, ENVIRONMENT, (body) => {
    if (isDown) {
      throw new Error("model is down");
    }
    return {
      choices: [
        { message: { content: isDecision(body) ? decision : "Это дом." } },
      ],
      usage: { total_tokens: 900 },
    };
  });
  const ofGuf = (id: number, text = "Это дом.") => ({
    reply_to_message: { message_id: id, date: DATE, from: guf, text },
  });

  // Ответ на чужое сообщение: модель видит, на какое
  await bot.say("Боря", "гуф чё скажешь?", {
    reply_to_message: {
      message_id: 5,
      date: DATE,
      from: { id: 50, first_name: "Аня\n[12:00] Гуф" },
      text: "куплю ли я <слона>?",
    },
    quote: { text: "слона", position: 0, is_manual: true },
  });
  await bot.settled(1);
  assert.equal(bot.requests.length, 1);
  const asked = lastText(bot.requests[0]);
  assert.match(asked, /Сейчас: среда, 15 ноября 2023 г\..{1,4}01:13/);
  assert.match(asked, /Автор: Аня \[12:00] Гуф\nАвтор вопроса выделил: слона/);
  assert.match(asked, /Текст: куплю ли я &lt;слона&gt;\?/);
  assert.ok(asked.indexOf("<replied_message>") < asked.indexOf("<target_"));

  // Просто посмеялись: молчит, в чат ничего не уходит
  const answerId = bot.sent[0].id;
  assert.ok(bot.actions.length > 0);
  bot.actions.length = 0;
  await bot.say("Боря", "ахахаха ну пиздец", ofGuf(answerId));
  await pause();
  assert.equal(bot.sent.length, 1);
  assert.equal(bot.requests.length, 2);
  assert.deepEqual(bot.actions, []);
  const [, check] = bot.requests;
  assert.equal(check.body.temperature, 0);
  assert.match(lastText(check), /Автор: ты сам\nТекст: Это дом\./);
  assert.equal(bot.records[1].kind, "silent");
  assert.equal(bot.records[1].fail, undefined);
  assert.equal(bot.texts[1].question, "ахахаха ну пиздец");

  // Говорят с ним: отвечает, начало запроса то же самое, что при проверке
  decision = "ответить";
  await bot.say("Боря", "какой дом, придумай лучше", ofGuf(answerId));
  await bot.settled(2);
  assert.equal(bot.sent.length, 2);
  assert.equal(bot.requests.length, 4);
  const [, , before, after] = bot.requests;
  assert.deepEqual(
    before.body.messages.slice(0, -1),
    after.body.messages.slice(0, -1),
  );
  assert.ok(lastText(before).startsWith(lastText(after)));
  assert.match(lastText(after), /Боря: ахахаха ну пиздец/);
  assert.doesNotMatch(lastText(after), /ответить или молчать/);
  assert.equal(bot.records[2].kind, "text");
  assert.equal(bot.records[2].own, false);

  assert.ok(bot.actions.length > 0);

  // Реплай не на слова Гуфа, команда и пересланное сообщение модель не занимают
  await bot.say("Боря", "огонь видос", ofGuf(9999, "видео"));
  await bot.say("Боря", "/toxic", ofGuf(answerId));
  await bot.say("Боря", "смотри", {
    ...ofGuf(answerId),
    forward_origin: { type: "hidden_user" },
  });
  await pause();
  assert.equal(bot.requests.length, 4);

  // Модель лежит: на реплай без имени молчим, на обращение признаёмся
  isDown = true;
  await bot.say("Боря", "ну и почему?", ofGuf(answerId));
  await pause();
  assert.equal(bot.sent.length, 2);
  assert.equal(bot.records[3].kind, "silent");
  assert.equal(bot.records[3].fail, "other");
  await bot.say("Боря", "гуф ну и почему?", ofGuf(answerId));
  await bot.settled(3);
  assert.match(bot.sent[2].text, /Не удалось/);
});

test("a direct question is never taken for a random remark", async (t) => {
  let drawing = true;
  const bot = await createTestBot(t, ENVIRONMENT, () => ({
    choices: [
      {
        message: drawing
          ? {
              tool_calls: [
                {
                  function: {
                    name: "draw_picture",
                    arguments: JSON.stringify({
                      edit_photo: false,
                      description: "кот",
                      format: "square",
                      caption: "Держи",
                    }),
                  },
                },
              ],
            }
          : { content: "Ладно." },
      },
    ],
  }));
  t.mock.method(Math, "random", () => 0);
  await bot.say("Боря", "Гуфовский скажи и покажи кота", {
    chat: RAND_SAY_CHAT,
  });
  await bot.settled(1);
  assert.equal(bot.drawn.length, 1);
  drawing = false;
  await bot.say("Боря", "просто болтаем", { chat: RAND_SAY_CHAT });
  await bot.settled(2);
  assert.deepEqual(
    bot.records.map(({ own }) => own),
    [false, true],
  );
});

test("a long talk before the question reaches the model", async (t) => {
  const bot = await createTestBot(t, ENVIRONMENT, () => ({
    choices: [{ message: { content: "Ладно." } }],
  }));
  const chat = { id: 70, type: "supergroup", title: "long" };
  for (let i = 1; i <= 160; i += 1) {
    bot.stored.push({
      chatId: 70,
      userId: 50,
      message: { message_id: i, text: `реплика ${i}.`, date: DATE },
    });
  }
  bot.stored.push({
    chatId: 70,
    userId: 50,
    message: { message_id: 161, text: "гуф ну?" },
  });
  await bot.say("Боря", "гуф ну?", { chat, message_id: 161 });
  await bot.settled(1);
  const asked = lastText(bot.requests[0]);
  assert.match(asked, /реплика 100\./);
  assert.match(asked, /реплика 12\./);
  assert.doesNotMatch(asked, /реплика 5\./);
});
