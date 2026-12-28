import mongoose from "mongoose";

// Один запрос к модели: только цифры, без текста переписки. Отсюда берёт данные дашборд
const requestSchema = new mongoose.Schema(
  {
    chatId: { type: Number, required: true },
    chatTitle: String,
    isPrivate: Boolean,
    // Пусто, если бот вставил слово сам
    userId: Number,
    userName: String,
    own: { type: Boolean, default: false },
    askedAt: { type: Date, required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, required: true },
    modelMs: Number, // сколько из этого времени была занята модель
    kind: String, // text, photo, link, draw, edit, recap, silent
    fail: String, // почему человек остался без ответа
    drawProblem: String,
    linkProblem: String,
    retried: Boolean,
    picture: Boolean, // картинка нарисована и потрачена из лимита
    cloudflare: Boolean, // её рисовал Cloudflare: правка фото или сбой дома
    model: String,
    cachedTokens: Number,
    promptTokens: Number,
    completionTokens: Number,
    readMs: Number,
    writeMs: Number,
    newDialog: Boolean,
    trimmed: Boolean, // после ответа забыта старая половина диалога
  },
  { collection: "llmRequests", versionKey: false },
);
requestSchema.index({ finishedAt: 1 });

// Тексты лежат отдельно, чтобы у дашборда не было к ним доступа
const textSchema = new mongoose.Schema(
  {
    _id: { type: mongoose.Schema.Types.ObjectId, required: true }, // как у запроса
    at: { type: Date, required: true },
    question: String,
    tools: [String],
    answer: String,
  },
  { collection: "llmTexts", versionKey: false },
);

const startSchema = new mongoose.Schema(
  { at: { type: Date, required: true }, version: String },
  { collection: "botStarts", versionKey: false },
);

// Одна запись, бот обновляет её каждые полминуты
const stateSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    seenAt: Date,
    startedAt: Date,
    version: String,
    modelDownSince: Date, // пусто, если модель отвечает
    unanswered: Number,
    oldestAskedAt: Date,
  },
  { collection: "botState", versionKey: false },
);

export const llmRequestModel = mongoose.model("llmRequests", requestSchema);
export const llmTextModel = mongoose.model("llmTexts", textSchema);
export const botStartModel = mongoose.model("botStarts", startSchema);
export const botStateModel = mongoose.model("botState", stateSchema);
