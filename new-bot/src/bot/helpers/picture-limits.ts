import { DrawingError } from "./drawing.js";
import { EDIT_LIMITS, PICTURE_LIMITS } from "./picture-quota.js";

export type PictureCounter = {
  get: (key: string) => Promise<number>;
  add: (key: string, expiresAt: Date) => Promise<void>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

// Сутки считаются по UTC, как и бесплатный лимит Cloudflare
export class PictureLimits {
  private readonly counter: PictureCounter;

  private readonly now: () => number;

  constructor(counter: PictureCounter, now: () => number = Date.now) {
    this.counter = counter;
    this.now = now;
  }

  private keys(userId: number, chatId: number, isEdit: boolean) {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    const day = isEdit ? `${date}:edit` : date;
    return {
      person: `${day}:person:${userId}`,
      chat: `${day}:chat:${chatId}`,
      bot: `${day}:bot`,
    };
  }

  async check(userId: number, chatId: number, isEdit: boolean): Promise<void> {
    const keys = this.keys(userId, chatId, isEdit);
    const limits = isEdit ? EDIT_LIMITS : PICTURE_LIMITS;
    for (const scope of ["person", "chat", "bot"] as const) {
      // eslint-disable-next-line no-await-in-loop
      if ((await this.counter.get(keys[scope])) >= limits[scope]) {
        throw new DrawingError(
          isEdit ? "edits" : scope,
          `daily limit of the ${scope}`,
        );
      }
    }
  }

  async spend(userId: number, chatId: number, isEdit: boolean): Promise<void> {
    const expiresAt = new Date(this.now() + 2 * DAY_MS);
    await Promise.all(
      Object.values(this.keys(userId, chatId, isEdit)).map((key) =>
        this.counter.add(key, expiresAt),
      ),
    );
  }
}
