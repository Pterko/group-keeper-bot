import mongoose from "mongoose";

// Сколько картинок нарисовано за сутки: человеку, чату и всем вместе
const pictureCountSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: "pictureCounts" },
);

pictureCountSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const pictureCountModel = mongoose.model(
  "pictureCounts",
  pictureCountSchema,
);
