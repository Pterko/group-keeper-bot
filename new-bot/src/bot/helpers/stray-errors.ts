import newrelic from "newrelic";
import type { Context } from "#root/bot/context.js";
import { logger } from "#root/logger.js";

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// Для отправок, результата которых не ждём. В чате может быть запрещено писать,
// и это не повод ронять бота
export function quietly(ctx: Context, sending: Promise<unknown>): void {
  sending.catch((error) => {
    ctx.logger.warn({ msg: "telegram call failed", error: messageOf(error) });
  });
}

// Ошибка, которую никто не поймал, пишется в лог, а бот работает дальше.
// OpenCV при загрузке ставит свой обработчик, который завершает весь процесс:
// убираем его, поэтому вызывать после всех импортов
export function surviveStrayErrors(): void {
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    logger.error({
      msg: "unhandled rejection",
      error: error.message,
      stack: error.stack,
    });
    newrelic.noticeError(error);
  });
}
