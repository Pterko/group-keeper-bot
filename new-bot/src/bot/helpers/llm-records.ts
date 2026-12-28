import axios from "axios";
import { GrammyError, HttpError } from "grammy";
import mongoose from "mongoose";
import { logger } from "#root/logger.js";
import {
  botStartModel,
  botStateModel,
  llmRequestModel,
  llmTextModel,
} from "#root/models/llmRecords.js";

export type FailReason =
  | "unreachable"
  | "timeout"
  | "rejected"
  | "empty"
  | "telegram"
  | "other";

export class EmptyAnswerError extends Error {
  constructor() {
    super("empty answer from llm");
  }
}

export function failReasonOf(error: unknown): FailReason {
  if (error instanceof EmptyAnswerError) {
    return "empty";
  }
  if (error instanceof GrammyError || error instanceof HttpError) {
    return "telegram";
  }
  if (!axios.isAxiosError(error)) {
    return "other";
  }
  if (error.code === "ECONNABORTED" || error.response?.status === 504) {
    return "timeout";
  }
  const status = error.response?.status ?? 0;
  // 409: сервер занят сменой модели, 429: очередь
  return status >= 400 && status < 500 && ![409, 429].includes(status)
    ? "rejected"
    : "unreachable";
}

export type LlmRecord = {
  chatId: number;
  chatTitle: string;
  isPrivate: boolean;
  userId?: number;
  userName?: string;
  own: boolean;
  askedAt: number;
  startedAt: number;
  finishedAt: number;
  modelMs: number;
  // silent: ответили на сообщение бота, но ответа не ждут, и он промолчал
  kind: "text" | "photo" | "link" | "draw" | "edit" | "recap" | "silent";
  fail?: FailReason;
  drawProblem?: string;
  linkProblem?: string;
  retried?: boolean;
  picture?: boolean;
  cloudflare?: boolean;
  model?: string;
  cachedTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  readMs?: number;
  writeMs?: number;
  newDialog?: boolean;
  trimmed?: boolean;
};

export type LlmTexts = { question: string; tools: string[]; answer?: string };

// Учёт не должен задерживать или ломать ответ: ждать запись не нужно, сбой уходит в лог
export async function saveRecord(
  record: LlmRecord,
  texts: LlmTexts,
): Promise<void> {
  const _id = new mongoose.Types.ObjectId();
  const results = await Promise.allSettled([
    llmRequestModel.create({ _id, ...record }),
    llmTextModel.create({ _id, at: record.askedAt, ...texts }),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      // В тексте ошибки базы бывает сам документ, поэтому пишем только её имя
      logger.error({
        msg: "llm record not saved",
        error: result.reason instanceof Error ? result.reason.name : "unknown",
      });
    }
  }
}

const RETRY_MS = 10 * 60_000;

// Раньше база удаляла тексты через 30 дней. Индекс, который это делал, остался в уже
// созданных базах, снимаем его. Убрать, когда все боты обновятся
export async function stopDeletingTexts(): Promise<void> {
  try {
    await llmTextModel.collection.dropIndex("at_1");
    logger.info({ msg: "llm texts are kept forever now" });
  } catch (error) {
    const { code, name } = error as { code?: number; name?: string };
    // 26 и 27: коллекции или индекса уже нет
    if (code !== 26 && code !== 27) {
      logger.error({ msg: "llm texts may still expire", error: name, code });
      setTimeout(() => void stopDeletingTexts(), RETRY_MS).unref();
    }
  }
}

const HEARTBEAT_MS = 30_000;
// О коротких обрывах связи не сообщаем, и о новом сбое не чаще раза в 10 минут
const ALERT_AFTER_MS = 2 * 60_000;
const ALERT_GAP_MS = 10 * 60_000;

export type BotLoad = { unanswered: number; oldestAskedAt?: number };

// Раз в полминуты записывает, что бот жив, отвечает ли модель и сколько вопросов ждёт
export function startHeartbeat(
  isModelAlive: () => Promise<boolean>,
  load: () => BotLoad,
  // Модель упала (down) или поднялась. since: с какого времени она не отвечала
  onModelChange: (isDown: boolean, since: number) => void = () => {},
): void {
  const startedAt = Date.now();
  const version = process.env.APP_VERSION || "local";
  let firstFailAt: number | undefined;
  let failures = 0;
  let alertedSince: number | undefined;
  let alertedAt = Number.NEGATIVE_INFINITY;
  let successes = 0;

  const beat = async () => {
    if (await isModelAlive()) {
      firstFailAt = undefined;
      failures = 0;
      successes += 1;
      // Один удачный ответ ещё не значит, что всё наладилось
      if (alertedSince !== undefined && successes > 1) {
        onModelChange(false, alertedSince);
        alertedSince = undefined;
      }
    } else {
      firstFailAt ??= Date.now();
      failures += 1;
      successes = 0;
      if (
        alertedSince === undefined &&
        Date.now() - firstFailAt >= ALERT_AFTER_MS &&
        Date.now() - alertedAt >= ALERT_GAP_MS
      ) {
        alertedSince = firstFailAt;
        alertedAt = Date.now();
        onModelChange(true, firstFailAt);
      }
    }
    const { unanswered, oldestAskedAt } = load();
    // null, а не undefined: иначе в базе осталось бы прежнее значение
    await botStateModel.updateOne(
      { _id: "bot" },
      {
        $set: {
          seenAt: Date.now(),
          startedAt,
          version,
          // Одна неудачная проверка ещё не сбой
          modelDownSince: failures > 1 ? firstFailAt : null,
          unanswered,
          oldestAskedAt: oldestAskedAt ?? null,
        },
      },
      { upsert: true },
    );
  };
  const report = (error: unknown) =>
    logger.error({
      msg: "bot state not saved",
      error: error instanceof Error ? error.name : "unknown",
    });

  let isBeating = false;
  const tick = async () => {
    if (isBeating) {
      return;
    }
    isBeating = true;
    await beat().catch(report);
    isBeating = false;
  };
  void botStartModel.create({ at: startedAt, version }).catch(report);
  void tick();
  setInterval(tick, HEARTBEAT_MS).unref();
}
