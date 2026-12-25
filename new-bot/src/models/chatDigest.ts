import mongoose from "mongoose";

// Короткий конспект куска переписки. Из них бот пересказывает чат и вспоминает, о чём
// говорили, когда начинает диалог заново
const digestSchema = new mongoose.Schema(
  {
    chatId: { type: Number, required: true },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    // Последнее сообщение куска, следующий начинается после него
    lastId: { type: mongoose.Schema.Types.ObjectId, required: true },
    count: Number,
    text: { type: String, default: "" }, // пусто, если модель так и не смогла
    ms: Number,
  },
  { collection: "chatDigests", versionKey: false },
);
digestSchema.index({ chatId: 1, to: 1 });

export const chatDigestModel = mongoose.model("chatDigests", digestSchema);
