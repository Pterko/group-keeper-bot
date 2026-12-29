import mongoose from "mongoose";

// Что участники чата просили бота запомнить. Весь чат в одном документе: предел, номер и
// версия меняются одной операцией базы
const noteSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true }, // не повторяется, даже если заметку убрали
    text: { type: String, required: true },
    authorId: Number,
    authorName: String,
    at: { type: Date, required: true },
  },
  { _id: false },
);

const memorySchema = new mongoose.Schema(
  {
    _id: { type: Number, required: true }, // чат
    version: { type: Number, default: 0 }, // растёт с каждой правкой списка
    lastNumber: { type: Number, default: 0 },
    notes: { type: [noteSchema], default: [] },
  },
  { collection: "chatMemories", versionKey: false },
);

export const chatMemoryModel = mongoose.model("chatMemories", memorySchema);
