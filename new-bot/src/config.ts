import "dotenv/config";
import z from "zod";
import { parseEnv, port } from "znv";
import { API_CONSTANTS } from "grammy";

const createConfigFromEnvironment = (environment: NodeJS.ProcessEnv) => {
  const config = parseEnv(environment, {
    NODE_ENV: z.enum(["development", "production"]),
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"])
      .default("info"),
    BOT_MODE: {
      schema: z.enum(["polling", "webhook"]),
      defaults: {
        production: "webhook" as const,
        development: "polling" as const,
      },
    },
    BOT_TOKEN: z.string(),
    BOT_WEBHOOK: z.string().default(""),
    BOT_SERVER_HOST: z.string().default("0.0.0.0"),
    BOT_SERVER_PORT: port().default(80),
    BOT_ALLOWED_UPDATES: z
      .array(z.enum(API_CONSTANTS.ALL_UPDATE_TYPES))
      .default([]),
    BOT_ADMINS: z.array(z.string()).default([]),
    // По этому поясу модель узнаёт дату и время
    BOT_TIMEZONE: z.string().trim().default("Europe/Moscow"),

    BRAVE_SEARCH_API_KEY: z.string().trim().default(""),
    SERPKITE_API_KEY: z.string().trim().default(""),
    YT_API_KEY: z.string(),
    MONGODB_URI: z.string(),
    OLLAMA_URL: z.string().default("http://localhost:11434"),
    OLLAMA_TOKEN: z.string().default(""),
    // Qwen4 дома, за шлюзом. Заданы адрес и ключ: отвечает она, иначе прежняя Ollama
    LLM_URL: z.string().trim().default(""),
    LLM_KEY: z.string().trim().default(""),
    // Сертификат шлюза в base64 одной строкой: бот доверяет только ему
    LLM_CERT: z.string().trim().default(""),
    // Рисование через Cloudflare Workers AI. Без обоих значений бот не рисует
    CF_ACCOUNT_ID: z.string().trim().default(""),
    CF_AI_TOKEN: z.string().trim().default(""),
    // Воркер, который читает страницы по ссылкам. Без обоих значений бот ссылки не открывает
    LINK_WORKER_URL: z.string().trim().default(""),
    LINK_WORKER_KEY: z.string().trim().default(""),
    // Долгая память: «Гуф, запомни…», /memory и /forget. Работает только с Qwen4
    BOT_MEMORY: z.boolean().default(false),
    FURRY_PATH: z.string().default("/app/furry/"),
    YTDLP_PATH: z.string().default("/usr/local/bin/yt-dlp"),
    FFMPEG_PATH: z.string().default("/usr/bin/ffmpeg"),
    FFPROBE_PATH: z.string().default("/usr/bin/ffprobe"),
    MEDIA_STORAGE_GROUP_ID: z.string(),
    YT_COOKIES_PATH: z.string().default(""),
    COBALT_API_URL: z.string(),
    // URL for proxied Cobalt API, used as fallback when direct API calls fail
    COBALT_PROXIED_API_URL: z.string(),
    FSA_TOKEN: z.string().optional(),
    // loadvidapi — internal async video resolver, tried first for supported services.
    // Empty token disables the integration entirely (legacy chains keep working)
    LOADVIDAPI_URL: z.string().default("https://loadvidapi.fox.wf"),
    LOADVIDAPI_TOKEN: z.string().default(""),
  });

  if (config.BOT_MODE === "webhook") {
    // validate webhook url in webhook mode
    z.string()
      .url()
      .parse(config.BOT_WEBHOOK, {
        path: ["BOT_WEBHOOK"],
      });
  }

  // С опечаткой в поясе бот не ответил бы ни на один вопрос: лучше узнать сразу
  Intl.DateTimeFormat("ru-RU", { timeZone: config.BOT_TIMEZONE });

  return {
    ...config,
    isDev: process.env.NODE_ENV === "development",
    isProd: process.env.NODE_ENV === "production",
  };
};

export type Config = ReturnType<typeof createConfigFromEnvironment>;

export const config = createConfigFromEnvironment(process.env);
