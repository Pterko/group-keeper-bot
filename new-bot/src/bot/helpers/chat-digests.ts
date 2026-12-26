import axios from "axios";
import type mongoose from "mongoose";
import { logger } from "#root/logger.js";
import { chatDigestModel } from "#root/models/chatDigest.js";
import { chatMessageModel } from "#root/models/chatMessage.js";
import { llmRequestModel } from "#root/models/llmRecords.js";
import {
  FORGET_COMMAND,
  escapeLine,
  formatTime,
  shortLine,
  type ChatDocument,
} from "./llama-text.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const CHUNK_MESSAGES = 150;
const CHUNK_CHARS = 10_000;
const TICK_MS = 60_000;
const RETRY_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;
// Больше за один обход не нужно даже самому шумному чату, а ошибка не займёт карту навечно
const MAX_CHUNKS_PER_TICK = 60;
// Конспектируем только там, где бота недавно звали
const ACTIVE_CHAT_MS = 7 * DAY_MS;

const RECAP_MESSAGES = 300;
const RECAP_CHARS = 12_000;
const RECAP_DIGESTS = 45;
const NOTES_DIGESTS = 12;
export const MAX_RECAP_MS = 3 * DAY_MS;
// Кто молчал столько, тот мог что-то пропустить
const ABSENCE_MS = HOUR_MS;
// Ночью «сегодня» это ещё прошедший день
const DAY_STARTS_AT_HOUR = 5;

type StoredMessage = ChatDocument & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};
type Digest = { from: Date; to: Date; text: string };
export type Range = { from: Date; to: Date };

const HAS_WORDS = {
  $or: [
    { "message.text": { $exists: true } },
    { "message.caption": { $exists: true } },
    { "message.photo": { $exists: true } },
  ],
};
const MESSAGE_FIELDS = {
  createdAt: 1,
  "message.message_id": 1,
  "message.text": 1,
  "message.caption": 1,
  "message.photo.width": 1,
  "message.from.first_name": 1,
  "message.from.last_name": 1,
};

type Chunk = Range & {
  chatId: number;
  lastId: mongoose.Types.ObjectId;
  count: number;
  text: string;
};

// Следующий неразобранный кусок чата или ничего, если на целый ещё не набралось
export async function nextChunk(
  chatId: number,
  timeZone: string,
  now = Date.now(),
): Promise<Chunk | undefined> {
  const last = await chatDigestModel
    .findOne({ chatId }, { to: 1, lastId: 1 })
    .sort({ to: -1, lastId: -1 })
    .lean();
  const isRecent = last && now - last.to.getTime() < MAX_RECAP_MS;
  const documents = (await chatMessageModel
    .find(
      {
        chatId,
        ...(isRecent
          ? {
              // Альбомы попадают в базу в одну миллисекунду
              $and: [
                HAS_WORDS,
                {
                  $or: [
                    { createdAt: { $gt: last.to } },
                    { createdAt: last.to, _id: { $gt: last.lastId } },
                  ],
                },
              ],
              createdAt: { $gte: last.to },
            }
          : { createdAt: { $gte: new Date(now - DAY_MS) }, ...HAS_WORDS }),
      },
      MESSAGE_FIELDS,
    )
    .sort({ createdAt: 1, _id: 1 })
    .limit(CHUNK_MESSAGES)
    .lean()) as unknown as StoredMessage[];

  const taken: StoredMessage[] = [];
  const lines: string[] = [];
  let chars = 0;
  for (const document of documents) {
    const line = shortLine(document, timeZone);
    if (chars + line.length > CHUNK_CHARS) {
      break;
    }
    taken.push(document);
    lines.push(line);
    chars += line.length + 1;
  }
  const isFull =
    documents.length === CHUNK_MESSAGES || taken.length < documents.length;
  const newest = taken.at(-1);
  return isFull && newest
    ? {
        chatId,
        from: taken[0].createdAt,
        to: newest.createdAt,
        lastId: newest._id,
        count: taken.length,
        text: lines.join("\n"),
      }
    : undefined;
}

export type DigestOptions = {
  timeZone: string;
  // Просит модель законспектировать кусок. signal: пришёл вопрос, пора уступить
  write: (text: string, signal: AbortSignal) => Promise<string>;
  isIdle: () => boolean;
};

class EmptyDigestError extends Error {
  constructor() {
    super("empty digest");
  }
}

// Пока вопросов нет, бот понемногу конспектирует переписку
export class DigestWriter {
  private readonly options: DigestOptions;

  private controller?: AbortController;

  private isBusy = false;

  private retryAt = 0;

  private attempts = new Map<string, number>();

  constructor(options: DigestOptions) {
    this.options = options;
  }

  start(): void {
    setInterval(() => void this.tick(), TICK_MS).unref();
  }

  // Видеокарта нужна для ответа. Прерванный кусок возьмём в следующий раз
  pause(): void {
    this.controller?.abort();
  }

  async tick(): Promise<void> {
    if (this.isBusy || Date.now() < this.retryAt || !this.options.isIdle()) {
      return;
    }
    this.isBusy = true;
    try {
      const chats: number[] = await llmRequestModel.distinct("chatId", {
        finishedAt: { $gt: new Date(Date.now() - ACTIVE_CHAT_MS) },
        isPrivate: false,
      });
      for (const chatId of chats) {
        try {
          for (let count = 0; count < MAX_CHUNKS_PER_TICK; count += 1) {
            // Куски идут по порядку, поэтому по одному
            // eslint-disable-next-line no-await-in-loop
            if (!this.options.isIdle() || !(await this.writeNext(chatId))) {
              break;
            }
          }
        } catch (error) {
          // Неудачный кусок одного чата не должен задерживать остальные
          if (!(error instanceof EmptyDigestError)) {
            throw error;
          }
          this.retryAt = Date.now() + RETRY_MS;
        }
      }
    } catch (error) {
      this.retryAt = Date.now() + RETRY_MS;
      logger.warn({
        msg: "chat digest failed",
        error: error instanceof Error ? error.message : "unknown",
      });
    } finally {
      this.isBusy = false;
    }
  }

  private async writeNext(chatId: number): Promise<boolean> {
    const chunk = await nextChunk(chatId, this.options.timeZone);
    if (!chunk || !this.options.isIdle()) {
      return false;
    }
    const controller = new AbortController();
    this.controller = controller;
    const startedAt = Date.now();
    let text: string;
    try {
      text = await this.options.write(chunk.text, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        return false;
      }
      const status = axios.isAxiosError(error) ? error.response?.status : 0;
      if (status !== 400 && status !== 413) {
        throw error;
      }
      text = ""; // модель не приняла именно этот кусок
    } finally {
      this.controller = undefined;
    }
    if (!text) {
      const key = String(chunk.lastId);
      const attempts = (this.attempts.get(key) ?? 0) + 1;
      this.attempts.set(key, attempts);
      if (attempts < MAX_ATTEMPTS) {
        throw new EmptyDigestError();
      }
      // Иначе бот застрял бы на этом куске навсегда
      this.attempts.delete(key);
    }
    const ms = Date.now() - startedAt;
    const { from, to, lastId, count } = chunk;
    await chatDigestModel.create({ chatId, from, to, lastId, count, text, ms });
    logger.info({ msg: "chat digest written", count, chars: text.length, ms });
    return true;
  }
}

async function digestsBetween(
  chatId: number,
  { from, to }: Range,
  limit: number,
): Promise<Digest[]> {
  const digests = (await chatDigestModel
    .find(
      { chatId, to: { $gt: from }, from: { $lt: to }, text: { $ne: "" } },
      { from: 1, to: 1, text: 1 },
    )
    .sort({ to: -1 })
    .limit(limit)
    .lean()) as Digest[];
  return digests.reverse();
}

// Конспект написан со слов людей, поэтому это тоже чужой текст
function digestBlock(digests: Digest[], timeZone: string): string {
  return digests.length > 0
    ? `<chat_notes>\n${digests
        .map(
          ({ from, to, text }) =>
            `[${formatTime(from, timeZone)} – ${formatTime(to, timeZone)}] ${escapeLine(text)}`,
        )
        .join("\n")}\n</chat_notes>`
    : "";
}

// Что бот помнит о последних сутках, начиная диалог заново. Если просили забыть, то только
// то, что было после этой просьбы: сама команда лежит среди сообщений чата
export async function loadNotes(
  chatId: number,
  timeZone: string,
  now = Date.now(),
): Promise<string> {
  const range = { from: new Date(now - DAY_MS), to: new Date(now) };
  const digests = await digestsBetween(chatId, range, NOTES_DIGESTS);
  if (digests.length === 0) {
    return "";
  }
  const [cleared] = (await chatMessageModel
    .find(
      {
        chatId,
        createdAt: { $gte: range.from },
        "message.text": FORGET_COMMAND,
      },
      { createdAt: 1 },
    )
    .sort({ createdAt: -1 })
    .limit(1)
    .lean()) as unknown as StoredMessage[];
  return digestBlock(
    digests.filter(({ from }) => !cleared || from > cleared.createdAt),
    timeZone,
  );
}

function dayStart(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((candidate) => candidate.type === type)?.value ?? 0);
  const hours = (part("hour") - DAY_STARTS_AT_HOUR + 24) % 24;
  const passed = ((hours * 60 + part("minute")) * 60 + part("second")) * 1000;
  return new Date(now.getTime() - passed);
}

// С какого времени человек мог что-то пропустить: последний раз, когда он замолчал на час.
// times: его сообщения от новых к старым
export function absentSince(now: Date, times: Date[]): Date | undefined {
  let later = now.getTime();
  for (const time of times) {
    if (later - time.getTime() >= ABSENCE_MS) {
      return time;
    }
    later = Math.min(later, time.getTime());
  }
  return undefined;
}

export type RecapWish = { period: string; hours?: number; topic?: string };

export async function recapRange(
  { period, hours }: RecapWish,
  { chatId, userId, at }: { chatId: number; userId: number; at: Date },
  timeZone: string,
): Promise<Range> {
  const today = dayStart(at, timeZone);
  if (period === "yesterday") {
    return { from: new Date(today.getTime() - DAY_MS), to: today };
  }
  if (period === "hours" && hours && hours > 0) {
    const ms = Math.min(hours * HOUR_MS, MAX_RECAP_MS);
    return { from: new Date(at.getTime() - ms), to: at };
  }
  if (period === "missed") {
    const own = (await chatMessageModel
      .find(
        {
          chatId,
          userId,
          createdAt: { $gte: new Date(at.getTime() - MAX_RECAP_MS), $lt: at },
        },
        { createdAt: 1 },
      )
      .sort({ createdAt: -1 })
      .limit(2000)
      .lean()) as unknown as { createdAt: Date }[];
    const since = absentSince(
      at,
      own.map(({ createdAt }) => createdAt),
    );
    // Не писал ни разу за весь срок: пропустил всё
    const never = own.length === 0 && new Date(at.getTime() - MAX_RECAP_MS);
    return { from: since ?? (never || today), to: at };
  }
  return { from: today, to: at };
}

export type ChatPast = {
  text: string; // конспекты и сообщения для модели, пусто, если никто не писал
  isPartial: boolean; // на весь срок записей не хватило
};

export async function readPast(
  chatId: number,
  range: Range,
  beforeMessageId: number,
  timeZone: string,
): Promise<ChatPast> {
  const documents = (await chatMessageModel
    .find(
      {
        chatId,
        createdAt: { $gte: range.from, $lte: range.to },
        ...HAS_WORDS,
      },
      MESSAGE_FIELDS,
    )
    .sort({ createdAt: -1 })
    .limit(RECAP_MESSAGES)
    .lean()) as unknown as StoredMessage[];

  // Самые новые сообщения дословно, сколько влезет
  const collect = (after?: Date) => {
    const lines: string[] = [];
    let chars = 0;
    for (const document of documents) {
      const { createdAt, message } = document;
      if (after && createdAt <= after) {
        return { lines, isWhole: true };
      }
      if ((message.message_id ?? 0) < beforeMessageId) {
        const line = shortLine(document, timeZone);
        if (chars + line.length > RECAP_CHARS) {
          return { lines, isWhole: false };
        }
        lines.unshift(line);
        chars += line.length + 1;
      }
    }
    return { lines, isWhole: documents.length < RECAP_MESSAGES };
  };

  let digests: Digest[] = [];
  let { lines, isWhole } = collect();
  if (!isWhole) {
    digests = await digestsBetween(chatId, range, RECAP_DIGESTS);
    ({ lines, isWhole } = collect(digests.at(-1)?.to));
    // До первого конспекта могла быть переписка, которую никто не записал
    const [first] = digests;
    isWhole &&= Boolean(first) && digests.length < RECAP_DIGESTS;
    if (isWhole && first.from > range.from) {
      isWhole = !(await chatMessageModel.exists({
        chatId,
        createdAt: { $gte: range.from, $lt: first.from },
        ...HAS_WORDS,
      }));
    }
  }
  return {
    text: [
      digestBlock(digests, timeZone),
      lines.length > 0
        ? `<chat_history>\n${lines.join("\n")}\n</chat_history>`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    isPartial: !isWhole,
  };
}
