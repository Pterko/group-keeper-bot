import type { Api } from "grammy";
import { config } from "#root/config.js";
import { logger } from "#root/logger.js";
import { formatTime } from "./llama-text.js";

// Личные сообщения хозяевам бота, когда модель пропала и когда вернулась. Telegram
// доставит их, только если человек сам хоть раз написал боту
export function tellAdmins(api: Pick<Api, "sendMessage">) {
  const admins = config.BOT_ADMINS.map(Number).filter((id) => id > 0);
  logger.info({ msg: "model alerts are on", admins: admins.length });
  return (isDown: boolean, since: number): void => {
    const start = formatTime(new Date(since), config.BOT_TIMEZONE);
    const minutes = Math.round((Date.now() - since) / 60_000);
    const text = isDown
      ? `Модель не отвечает с ${start}. Пока она лежит, я молчу или извиняюсь.`
      : `Модель снова отвечает. Не работала с ${start}, примерно ${minutes} мин.`;
    for (const admin of admins) {
      api.sendMessage(admin, text).catch((error) => {
        logger.warn({
          msg: "model alert not sent",
          error: error instanceof Error ? error.message : "unknown",
        });
      });
    }
  };
}
