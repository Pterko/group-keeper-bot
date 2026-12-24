import { DrawingError } from "./drawing.js";
import { PICTURE_LIMITS } from "./picture-quota.js";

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

  private keys(userId: number, chatId: number) {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    return {
      person: `${day}:person:${userId}`,
      chat: `${day}:chat:${chatId}`,
      bot: `${day}:bot`,
    };
  }

  async check(userId: number, chatId: number): Promise<void> {
    const keys = this.keys(userId, chatId);
    for (const scope of ["person", "chat", "bot"] as const) {
      // eslint-disable-next-line no-await-in-loop
      if ((await this.counter.get(keys[scope])) >= PICTURE_LIMITS[scope]) {
        throw new DrawingError(scope, "daily limit");
      }
    }
  }

  async spend(userId: number, chatId: number): Promise<void> {
    const expiresAt = new Date(this.now() + 2 * DAY_MS);
    await Promise.all(
      Object.values(this.keys(userId, chatId)).map((key) =>
        this.counter.add(key, expiresAt),
      ),
    );
  }
}
