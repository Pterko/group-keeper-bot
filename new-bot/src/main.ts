#!/usr/bin/env tsx

console.log('Bot starting...');

import { onShutdown } from "node-graceful-shutdown";
import { createBot } from "#root/bot/index.js";
import { config } from "#root/config.js";
import { logger } from "#root/logger.js";
import { createServer } from "#root/server/index.js";
import { connectToDatabase } from "#root/db.js";
import { run } from "@grammyjs/runner";
import { startHeartbeat, stopDeletingTexts } from "#root/bot/helpers/llm-records.js";
import { isLlamaAlive, llamaLoad, startChatDigests } from "#root/bot/features/llama.js";
import { tellAdmins } from "#root/bot/helpers/model-alerts.js";
import { surviveStrayErrors } from "#root/bot/helpers/stray-errors.js";


surviveStrayErrors();

try {
  await connectToDatabase();
  void stopDeletingTexts();
  const bot = createBot(config.BOT_TOKEN);
  const server = await createServer(bot);
  startHeartbeat(isLlamaAlive, llamaLoad, tellAdmins(bot.api));
  startChatDigests();

  // Graceful shutdown
  onShutdown(async () => {
    logger.info("shutdown");

    await server.close();
    await bot.stop();
  });

  if (config.BOT_MODE === "webhook") {
    // to prevent receiving updates before the bot is ready
    await bot.init();

    await server.listen({
      host: config.BOT_SERVER_HOST,
      port: config.BOT_SERVER_PORT,
    });

    await bot.api.setWebhook(config.BOT_WEBHOOK, {
      allowed_updates: config.BOT_ALLOWED_UPDATES,
    });
  } else if (config.BOT_MODE === "polling") {
    const runner = run(bot, {
      runner: {
        fetch: {
          allowed_updates: config.BOT_ALLOWED_UPDATES,
        },
        // Иначе после долгого сбоя сети пауза между попытками растёт до часов
        retryInterval: "quadratic",
      }
    });
    // Без получения сообщений бот бесполезен: выходим, Docker запустит заново
    runner.task()?.catch((error) => {
      logger.error({ msg: "polling stopped", error: String(error) });
      process.exit(1);
    });
    await bot.init();
    
    logger.info({
      msg: "bot running as:",
      bot: bot.botInfo
    })
  }
} catch (error) {
  logger.error(error);
  process.exit(1);
}
