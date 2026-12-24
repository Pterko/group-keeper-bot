import axios from "axios";
import { Bot } from "grammy";
import type { mock } from "node:test";
import type { Context } from "#root/bot/context.js";

// Настоящий обработчик бота, вместо Telegram, базы и модели подставные ответы.
// Настройки читаются при импорте, поэтому у каждого режима свой файл с тестами.
export async function createTestBot(
  t: { mock: typeof mock },
  environment: Record<string, string>,
  answer: (body: any) => unknown,
) {
  Object.assign(process.env, {
    NODE_ENV: "development",
    BOT_TOKEN: "1:test",
    YT_API_KEY: "x",
    MONGODB_URI: "mongodb://127.0.0.1:1/x",
    MEDIA_STORAGE_GROUP_ID: "1",
    COBALT_API_URL: "http://127.0.0.1:1",
    COBALT_PROXIED_API_URL: "http://127.0.0.1:1",
    NEW_RELIC_ENABLED: "false",
    NEW_RELIC_NO_CONFIG_FILE: "true",
    NEW_RELIC_LOG_ENABLED: "false",
    OLLAMA_URL: "http://ollama.test/api/generate",
    OLLAMA_TOKEN: "old-key",
    LLM_URL: "",
    LLM_KEY: "",
    ...environment,
  });
  const { llamaFeature } = await import("./llama.js");
  const { chatMessageModel } = await import("#root/models/chatMessage.js");

  const stored: any[] = [];
  const save = async (document: any) => {
    stored.push(structuredClone(document));
  };
  t.mock.method(chatMessageModel, "create", save as any);
  t.mock.method(chatMessageModel, "find", (({ chatId }: any) => ({
    sort: () => ({
      limit: async (count: number) =>
        stored
          .filter((document) => document.chatId === chatId)
          .reverse()
          .slice(0, count),
    }),
  })) as any);

  const requests: { url: string; body: any; key: string }[] = [];
  t.mock.method(axios, "post", (async (url: string, body: any, extra: any) => {
    requests.push({
      url,
      body: structuredClone(body),
      key: extra.headers.Authorization,
    });
    return { data: answer(body) };
  }) as any);

  const logs: string[] = [];
  const sent: any[] = [];
  let nextId = 100;
  const bot = new Bot<Context>("1:test", {
    botInfo: {
      id: 1,
      is_bot: true,
      first_name: "Гуфовский",
      username: "guf_bot",
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false,
      can_connect_to_business: false,
    } as any,
  });
  bot.api.config.use((async (_previous: any, method: string, payload: any) => {
    if (method !== "sendMessage") {
      return { ok: true, result: true };
    }
    nextId += 1;
    sent.push({ ...payload, id: nextId });
    return { ok: true, result: { message_id: nextId, chat: { id: 7 } } };
  }) as any);
  bot.use(async (ctx, next) => {
    const log = (entry: unknown) => logs.push(JSON.stringify(entry));
    ctx.logger = { info: log, error: log, warn: log } as any;
    ctx.triggeredFeatures = [];
    await next();
  });
  bot.use(llamaFeature);

  const say = async (name: string, text: string) => {
    nextId += 1;
    const message = {
      message_id: nextId,
      date: 1_700_000_000,
      chat: { id: 7, type: "supergroup", title: "test" },
      from: { id: 50, is_bot: false, first_name: name },
      text,
    };
    await save({ chatId: 7, userId: 50, message });
    await bot.handleUpdate({ update_id: nextId, message } as any);
  };
  // Ответ идёт через очередь, ждём, пока он появится в чате и в базе
  const settled = async (answers: number) => {
    for (let i = 0; i < 200 && sent.length < answers; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  };
  return { say, settled, requests, sent, logs, stored };
}
