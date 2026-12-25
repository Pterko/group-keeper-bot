import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { createTestBot } from "./llama-test-bot.js";

const DATE = 1_700_000_000_000;
const GROUP = { id: -70, type: "supergroup", title: "чат" };

const call = (parameters: object) => ({
  choices: [
    {
      message: {
        content: "",
        tool_calls: [
          {
            function: {
              name: "read_chat",
              arguments: JSON.stringify(parameters),
            },
          },
        ],
      },
    },
  ],
  usage: { total_tokens: 2000 },
});
const reply = (content: string, tokens = 900) => ({
  choices: [{ message: { content } }],
  usage: { total_tokens: tokens },
});

test("the bot retells the chat, remembers it and forgets on request", async (t) => {
  let wish: object | undefined;
  let tokens = 900;
  const bot = await createTestBot(
    t,
    { LLM_URL: "http://llm.test:8080", LLM_KEY: "new-key" },
    (body) =>
      wish && body.tool_choice === "auto"
        ? call(wish)
        : reply("Спорили про борщ. ".repeat(80), tokens),
  );
  const ask = (text: string) => bot.say("Боря", text, { chat: GROUP });
  const messagesOf = (index: number) => bot.requests.at(index)!.body.messages;
  bot.stored.push({
    _id: new mongoose.Types.ObjectId(),
    chatId: GROUP.id,
    userId: 51,
    createdAt: new Date(DATE - 60_000),
    message: {
      message_id: 1,
      text: "борщ <лучше>",
      from: { first_name: "Аня" },
    },
  });
  bot.digests.push({
    chatId: GROUP.id,
    from: new Date(DATE - 7_200_000),
    to: new Date(DATE + 1e12),
    text: "утром обсуждали лыжи",
  });

  // Пересказ читает отдельный запрос без диалога и инструментов
  wish = { period: "сегодня" };
  await ask("гуф что сегодня обсуждали?");
  await bot.settled(1);
  assert.equal(bot.requests.length, 2);
  const [, recap] = bot.requests;
  assert.equal(recap.body.tool_choice, "none");
  const page = messagesOf(1).at(-1).content;
  assert.match(page, /Аня: борщ &lt;лучше&gt;/);
  assert.match(page, /с 14\.11, \d\d:\d\d до 15\.11/);
  assert.ok(bot.sent[0].text.length > 500 && bot.sent[0].text.length <= 1000);
  assert.equal(bot.records[0].kind, "recap");
  assert.deepEqual(bot.texts[0].tools, ["пересказ: today"]);

  // Диалог помнит, что читал чат, но не саму переписку. В начале записи о прошлом
  wish = undefined;
  await ask("гуф ясно");
  await bot.settled(2);
  const dialog = messagesOf(-1);
  const opening = dialog.findIndex((message: any) =>
    String(message.content).startsWith("<chat_notes>"),
  );
  assert.ok(opening > 0);
  assert.deepEqual(dialog[opening + 1], {
    role: "assistant",
    content: "Помню.",
  });
  assert.ok(dialog.some(({ role }: any) => role === "tool"));
  assert.doesNotMatch(JSON.stringify(dialog), /Автор просит рассказать/);

  // Диалог разросся: старая половина забыта, записи снова в начале, и только один раз
  tokens = 30_000;
  await ask("гуф раз");
  await bot.settled(3);
  tokens = 900;
  await ask("гуф два");
  await bot.settled(4);
  const notes = messagesOf(-1).filter((message: any) =>
    String(message.content).startsWith("<chat_notes>"),
  );
  assert.equal(notes.length, 1);
  assert.doesNotMatch(JSON.stringify(messagesOf(-1)), /что сегодня обсуждали/);

  // Просят забыть: ни диалога, ни записей, ни старых сообщений
  await bot.say("Боря", "/clear_chat_context", {
    chat: GROUP,
    entities: [{ type: "bot_command", offset: 0, length: 19 }],
  });
  await bot.settled(5);
  assert.match(bot.sent[4].text, /забыл/);
  await ask("гуф три");
  await bot.settled(6);
  const fresh = JSON.stringify(messagesOf(-1).slice(-1));
  assert.equal(messagesOf(-1).length, messagesOf(0).length - 2);
  assert.doesNotMatch(fresh, /гуф два|лыжи|борщ/);
});
