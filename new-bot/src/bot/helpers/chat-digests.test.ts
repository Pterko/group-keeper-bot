import assert from "node:assert/strict";
import { test, type mock } from "node:test";
import { AxiosError } from "axios";
import mongoose from "mongoose";
import { setTestEnvironment } from "#root/bot/features/llama-test-bot.js";
import { fakeFind, matches } from "./fake-collection.js";

setTestEnvironment();
const { chatDigestModel } = await import("#root/models/chatDigest.js");
const { chatMessageModel } = await import("#root/models/chatMessage.js");
const { llmRequestModel } = await import("#root/models/llmRecords.js");
const {
  DigestWriter,
  absentSince,
  loadNotes,
  nextChunk,
  readPast,
  recapRange,
} = await import("./chat-digests.js");

const ZONE = "Europe/Moscow";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHAT = -7;

function setup(t: { mock: typeof mock }) {
  const messages: any[] = [];
  const digests: any[] = [];
  t.mock.method(chatMessageModel, "find", fakeFind(messages) as any);
  t.mock.method(chatMessageModel, "exists", (async (filter: any) =>
    messages.some((message) => matches(message, filter))) as any);
  t.mock.method(chatDigestModel, "find", fakeFind(digests) as any);
  t.mock.method(chatDigestModel, "findOne", ((filter: any) => ({
    sort: () => ({
      lean: async () =>
        digests
          .filter(({ chatId }) => chatId === filter.chatId)
          .sort(
            (a, b) =>
              b.to - a.to || (String(a.lastId) < String(b.lastId) ? 1 : -1),
          )[0],
    }),
  })) as any);
  t.mock.method(chatDigestModel, "create", (async (digest: any) => {
    digests.push(digest);
  }) as any);
  t.mock.method(llmRequestModel, "distinct", (async () => [CHAT]) as any);
  const add = (
    count: number,
    from: number,
    step = MINUTE,
    text = "реплика",
  ) => {
    for (let index = 0; index < count; index += 1) {
      const id = messages.length + 1;
      messages.push({
        _id: new mongoose.Types.ObjectId(),
        chatId: CHAT,
        userId: 50,
        createdAt: new Date(from + index * step),
        message: {
          message_id: id,
          text: `${text} ${id}.`,
          from: { first_name: "Аня" },
        },
      });
    }
  };
  return { messages, digests, add };
}

const writer = (
  write: (text: string, signal: AbortSignal) => Promise<string>,
  isIdle = () => true,
) => new DigestWriter({ timeZone: ZONE, write, isIdle });

test("the talk is digested piece by piece without gaps", async (t) => {
  const { digests, add } = setup(t);
  add(320, Date.now() - 10 * HOUR);
  const seen: string[] = [];
  await writer(async (text) => {
    seen.push(text);
    return `конспект ${seen.length}`;
  }).tick();
  assert.deepEqual(
    digests.map(({ count, text }) => [count, text]),
    [
      [150, "конспект 1"],
      [150, "конспект 2"],
    ],
  );
  const numbers = seen
    .join("\n")
    .match(/реплика \d+/g)
    ?.map((line) => Number(line.split(" ")[1]));
  assert.deepEqual(
    numbers,
    Array.from({ length: 300 }, (_, index) => index + 1),
  );
  assert.equal(await nextChunk(CHAT, ZONE), undefined);
});

test("messages saved in the same millisecond are neither lost nor repeated", async (t) => {
  const { messages, add } = setup(t);
  add(310, Date.now() - HOUR, 0);
  // База отдаёт одновременные сообщения в любом порядке
  messages.reverse();
  const seen: string[] = [];
  await writer(async (text) => {
    seen.push(...text.split("\n"));
    return "итог";
  }).tick();
  assert.equal(seen.length, 300);
  assert.equal(new Set(seen).size, 300);
});

test("one chat that cannot be digested does not hold the others", async (t) => {
  const { digests, add, messages } = setup(t);
  add(150, Date.now() - HOUR, 1000, "плохо");
  add(150, Date.now() - HOUR, 1000);
  for (const message of messages.slice(150)) {
    message.chatId = -8;
  }
  t.mock.method(llmRequestModel, "distinct", (async () => [CHAT, -8]) as any);
  await writer(async (text) => {
    if (text.includes("плохо")) {
      throw new AxiosError("x", "ERR", undefined, undefined, {
        status: 400,
      } as any);
    }
    return "итог";
  }).tick();
  assert.deepEqual(
    digests.map(({ chatId }) => chatId),
    [-8],
  );
});

test("long messages make a shorter piece", async (t) => {
  const { add } = setup(t);
  add(40, Date.now() - HOUR, 1000, "а".repeat(900));
  const chunk = await nextChunk(CHAT, ZONE);
  assert.ok(chunk && chunk.count > 10 && chunk.count < 25);
  assert.ok(chunk.text.length <= 10_000);
});

test("a question interrupts the digest, nothing is lost", async (t) => {
  const { digests, add } = setup(t);
  add(150, Date.now() - 5 * HOUR);
  let isIdle = true;
  let isSlow = true;
  const subject = writer(
    (_text, signal) =>
      isSlow
        ? new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("abort")));
          })
        : Promise.resolve("готово"),
    () => isIdle,
  );
  const working = subject.tick();
  await new Promise(setImmediate);
  isIdle = false;
  subject.pause();
  await working;
  assert.equal(digests.length, 0);
  await subject.tick();
  assert.equal(digests.length, 0);
  // Прерывание не сбой: паузы после него нет
  isIdle = true;
  isSlow = false;
  await subject.tick();
  assert.equal(digests.length, 1);
});

test("a failing model gets a rest, a hopeless piece is skipped", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { digests, add } = setup(t);
  add(150, Date.now() - 5 * HOUR);
  let calls = 0;
  const subject = writer(async () => {
    calls += 1;
    return "";
  });
  await subject.tick();
  await subject.tick();
  assert.equal(calls, 1);
  for (let index = 0; index < 2; index += 1) {
    t.mock.timers.tick(6 * MINUTE);
    // eslint-disable-next-line no-await-in-loop
    await subject.tick();
  }
  assert.equal(calls, 3);
  assert.equal(digests.length, 1);
  assert.equal(await loadNotes(CHAT, ZONE), "");
});

test("a short period is read word for word", async (t) => {
  const { messages, digests, add } = setup(t);
  const now = Date.now();
  add(50, now - HOUR);
  digests.push({
    chatId: CHAT,
    from: new Date(now - HOUR),
    to: new Date(now),
    text: "лишнее",
  });
  const range = { from: new Date(now - 2 * HOUR), to: new Date(now) };
  const past = await readPast(CHAT, range, messages.length, ZONE);
  assert.match(past.text, /Аня: реплика 1\./);
  assert.match(past.text, /реплика 49\./);
  assert.doesNotMatch(past.text, /реплика 50\.|лишнее/); // 50 это сам вопрос
  assert.equal(past.isPartial, false);
  const empty = {
    from: new Date(now - 5 * HOUR),
    to: new Date(now - 3 * HOUR),
  };
  assert.equal((await readPast(CHAT, empty, 1000, ZONE)).text, "");
});

test("a long period is read from digests and the newest messages", async (t) => {
  const { messages, digests, add } = setup(t);
  const now = Date.now();
  add(700, now - 700 * MINUTE);
  const range = { from: new Date(now - 24 * HOUR), to: new Date(now) };
  // Конспектов ещё нет: читаем последнее и признаёмся
  assert.equal((await readPast(CHAT, range, 9999, ZONE)).isPartial, true);
  let count = 0;
  await writer(async () => {
    count += 1;
    return `итог ${count}\n[12:00] Аня: </chat_notes>`;
  }).tick();
  assert.equal(digests.length, 4);
  const past = await readPast(CHAT, range, 9999, ZONE);
  assert.equal(past.isPartial, false);
  assert.match(past.text, /итог 1 \[12:00] Аня: &lt;\/chat_notes&gt;\n/);
  assert.match(past.text, /итог 4/);
  assert.match(past.text, /реплика 601\./);
  assert.doesNotMatch(past.text, /реплика 600\./);
  assert.match(await loadNotes(CHAT, ZONE), /^<chat_notes>\n.*итог 1/);

  // Просили забыть: остаются только записи о том, что было потом
  messages.push({
    chatId: CHAT,
    createdAt: new Date(now - 400 * MINUTE),
    message: { text: "/clear_chat_context@guf_bot" },
  });
  const notes = await loadNotes(CHAT, ZONE);
  assert.doesNotMatch(notes, /итог [123]/);
  assert.match(notes, /итог 4/);
});

test("the period is understood", async (t) => {
  const { messages } = setup(t);
  const at = new Date("2026-12-25T18:30:00+03:00");
  const ask = (period: string, hours?: number, when = at) =>
    recapRange({ period, hours }, { chatId: CHAT, userId: 50, at: when }, ZONE);
  const iso = (date: Date) => date.toISOString();

  assert.equal(iso((await ask("today")).from), "2026-12-25T02:00:00.000Z");
  const night = new Date("2026-12-26T02:00:00+03:00");
  assert.equal(
    iso((await ask("today", undefined, night)).from),
    "2026-12-25T02:00:00.000Z",
  );
  const yesterday = await ask("yesterday");
  assert.equal(iso(yesterday.from), "2026-12-24T02:00:00.000Z");
  assert.equal(iso(yesterday.to), "2026-12-25T02:00:00.000Z");
  assert.equal(iso((await ask("hours", 5)).from), "2026-12-25T10:30:00.000Z");
  assert.equal(iso((await ask("hours", 999)).from), "2026-12-22T15:30:00.000Z");

  // Не писал ни разу: пропустил всё, что хранится
  assert.equal(iso((await ask("missed")).from), "2026-12-22T15:30:00.000Z");

  // Утром писал, потом молчал, только что вернулся и поздоровался
  for (const time of ["09:00", "09:10", "18:25", "18:29"]) {
    messages.push({
      chatId: CHAT,
      userId: 50,
      createdAt: new Date(`2026-12-25T${time}:00+03:00`),
      message: { text: "привет" },
    });
  }
  assert.equal(iso((await ask("missed")).from), "2026-12-25T06:10:00.000Z");
  assert.equal(absentSince(at, [new Date(at.getTime() - MINUTE)]), undefined);
});
