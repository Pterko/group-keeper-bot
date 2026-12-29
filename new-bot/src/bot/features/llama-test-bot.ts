import { createCanvas } from "canvas";
import axios from "axios";
import { Bot } from "grammy";
import type { mock } from "node:test";
import type { Context } from "#root/bot/context.js";
import { fakeDocuments, fakeFind } from "#root/bot/helpers/fake-collection.js";

export function photoSizes(id: string) {
  return [
    { file_id: id, file_unique_id: id, width: 800, height: 600, file_size: 1 },
  ];
}

const jpeg = (width: number, height: number) =>
  createCanvas(width, height).toBuffer("image/jpeg");
const telegramPhoto = jpeg(400, 300);
// Пропорции другие, чтобы было видно, какую из картинок правили
const drawnPicture = jpeg(300, 400).toString("base64");

export function setTestEnvironment(environment: Record<string, string> = {}) {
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
    LLM_CERT: "",
    CF_ACCOUNT_ID: "",
    CF_AI_TOKEN: "",
    LINK_WORKER_URL: "",
    LINK_WORKER_KEY: "",
    BOT_MEMORY: "false",
    ...environment,
  });
}

// Настоящий обработчик бота, вместо Telegram, базы и модели подставные ответы.
// Настройки читаются при импорте, поэтому у каждого режима свой файл с тестами.
export async function createTestBot(
  t: { mock: typeof mock },
  environment: Record<string, string>,
  answer: (body: any) => unknown,
  readLink: (url: string) => unknown = () => ({ ok: false }),
) {
  setTestEnvironment(environment);
  const { llamaFeature } = await import("./llama.js");
  const { chatMessageModel } = await import("#root/models/chatMessage.js");
  const { pictureCountModel } = await import("#root/models/pictureCount.js");
  const { llmRequestModel, llmTextModel } = await import(
    "#root/models/llmRecords.js"
  );
  const { chatDigestModel } = await import("#root/models/chatDigest.js");
  const { chatMemoryModel } = await import("#root/models/chatMemory.js");
  const memory = fakeDocuments();
  t.mock.method(chatMemoryModel, "findById", memory.findById as any);
  t.mock.method(
    chatMemoryModel,
    "findOneAndUpdate",
    memory.findOneAndUpdate as any,
  );
  const digests: any[] = [];
  t.mock.method(chatDigestModel, "find", fakeFind(digests) as any);
  const records: any[] = [];
  const texts: any[] = [];
  t.mock.method(llmRequestModel, "create", (async (document: any) => {
    records.push(document);
  }) as any);
  t.mock.method(llmTextModel, "create", (async (document: any) => {
    texts.push(document);
  }) as any);
  const counts = new Map<string, number>();
  t.mock.method(pictureCountModel, "findById", (async (key: string) => ({
    count: counts.get(key) ?? 0,
  })) as any);
  t.mock.method(pictureCountModel, "updateOne", (async ({ _id }: any) => {
    counts.set(_id, (counts.get(_id) ?? 0) + 1);
  }) as any);

  const stored: any[] = [];
  const save = async (document: any) => {
    stored.push(structuredClone(document));
  };
  t.mock.method(chatMessageModel, "create", save as any);
  t.mock.method(chatMessageModel, "find", ((filter: any) => {
    // Прошлую переписку ищут по времени, для диалога хватает порядка
    if (filter.createdAt) {
      return fakeFind(stored)(filter);
    }
    const { chatId, $or } = filter;
    return {
      sort: () => ({
        limit: async (count: number) =>
          stored
            .filter(
              ({ chatId: id, message }) =>
                id === chatId && (message.text || ($or && message.photo)),
            )
            .reverse()
            .slice(0, count),
      }),
    };
  }) as any);

  t.mock.method(chatMessageModel, "exists", (async (filter: any) =>
    stored.some(
      ({ chatId, userId, message }) =>
        chatId === filter.chatId &&
        userId === filter.userId &&
        filter.createdAt.$gte < new Date(1_700_000_000_000) &&
        filter.createdAt.$lte > new Date(1_700_000_000_000) &&
        message.message_id === filter["message.message_id"],
    )) as any);

  const drawn: string[] = [];
  const edited: string[] = [];
  const opened: { url: string; key: string }[] = [];
  const requests: { url: string; body: any; key: string }[] = [];
  // Прогревы идут отдельно: тестам важно, что бот спросил у модели
  const warmUps: any[] = [];
  t.mock.method(axios, "post", (async (url: string, body: any, extra: any) => {
    if (url.includes("cloudflare")) {
      const prompt = body.get("prompt");
      if (prompt === "сбой") {
        throw new Error("Cloudflare is down");
      }
      drawn.push(prompt);
      edited.push(
        body.has("input_image_0")
          ? `${body.get("width")}x${body.get("height")}`
          : "",
      );
      return { data: { result: { image: drawnPicture } } };
    }
    if (url.includes("worker.test")) {
      opened.push({ url: body.url, key: extra.headers.Authorization });
      return { data: readLink(body.url) };
    }
    if (body.max_tokens === 1) {
      warmUps.push(structuredClone(body));
      return { data: { timings: { cache_n: 0, prompt_n: 1900 } } };
    }
    requests.push({
      url,
      body: structuredClone(body),
      key: extra.headers.Authorization,
    });
    return { data: await answer(body) };
  }) as any);

  t.mock.method(axios, "get", (async (url: string) => {
    if (url.endsWith("lost")) {
      throw Object.assign(new Error("Request failed"), { config: { url } });
    }
    const name = url.split("/").pop() ?? "";
    return {
      data: name === "real" ? telegramPhoto : Buffer.from(name),
    };
  }) as any);

  const logs: string[] = [];
  const sent: any[] = [];
  const actions: string[] = [];
  // Пока включено, Telegram не принимает сообщения. Число: сколько ещё раз откажет
  const telegram = { refusals: 0 };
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
    if (method === "getFile") {
      return { ok: true, result: { file_path: payload.file_id } };
    }
    if (method === "sendPhoto") {
      nextId += 1;
      sent.push({ ...payload, id: nextId });
      return {
        ok: true,
        result: { message_id: nextId, photo: photoSizes("drawn") },
      };
    }
    if (method === "sendChatAction") {
      actions.push(payload.action);
      throw new Error("Telegram is tired");
    }
    if (method !== "sendMessage") {
      return { ok: true, result: true };
    }
    if (telegram.refusals > 0) {
      telegram.refusals -= 1;
      throw new Error("Telegram is down");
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

  const say = async (name: string, text?: string, extra: object = {}) => {
    nextId += 1;
    const message = {
      message_id: nextId,
      date: 1_700_000_000,
      chat: { id: 7, type: "supergroup", title: "test" },
      from: { id: name === "Боря" ? 51 : 50, is_bot: false, first_name: name },
      ...(text === undefined ? {} : { text }),
      ...extra,
    };
    await save({ chatId: message.chat.id, userId: message.from.id, message });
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
  return {
    say,
    settled,
    requests,
    warmUps,
    opened,
    drawn,
    edited,
    sent,
    actions,
    logs,
    stored,
    memory,
    telegram,
    digests,
    records,
    texts,
  };
}
