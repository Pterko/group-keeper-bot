import assert from "node:assert/strict";
import { test } from "node:test";
import axios, { AxiosError, type AxiosResponse } from "axios";
import { DrawingError, PICTURE_LIMITS, drawPicture } from "./drawing.js";
import { PictureLimits } from "./picture-limits.js";

const account = { accountId: "acc", token: "cf-secret" };

test("drawPicture sends only the description and returns the image", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({
    data: { result: { image: Buffer.from("jpeg").toString("base64") } },
  }));
  const picture = await drawPicture(account, "лиса");
  assert.equal(picture.toString(), "jpeg");
  const [url, form] = post.mock.calls[0].arguments as unknown as [
    string,
    FormData,
  ];
  assert.match(url, /\/accounts\/acc\/ai\/run\/@cf\//);
  assert.deepEqual(
    [...form.entries()],
    [
      ["prompt", "лиса"],
      ["width", "1024"],
      ["height", "1024"],
    ],
  );
});

test("drawPicture explains failures without the key", async (t) => {
  for (const [status, problem] of [
    [429, "bot"],
    [400, "refused"],
    [500, "failed"],
    [401, "failed"],
  ] as const) {
    const post = t.mock.method(axios, "post", async () => {
      throw new AxiosError("bad", "ERR", undefined, undefined, {
        status,
        data: { errors: [{ code: 7 }] },
      } as AxiosResponse);
    });
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(drawPicture(account, "x"), (error: DrawingError) => {
      assert.equal(error.problem, problem);
      assert.doesNotMatch(error.message, /cf-secret/);
      return true;
    });
    post.mock.restore();
  }
});

test("PictureLimits counts people, chats and the whole bot for one UTC day", async () => {
  const counts = new Map<string, number>();
  let now = Date.UTC(2026, 11, 24, 23, 59);
  const limits = new PictureLimits(
    {
      get: async (key) => counts.get(key) ?? 0,
      add: async (key) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      },
    },
    () => now,
  );
  const spend = async (times: number, user: number, chat: number) => {
    for (let index = 0; index < times; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      await limits.check(user, chat);
      // eslint-disable-next-line no-await-in-loop
      await limits.spend(user, chat);
    }
  };
  const blocked = (user: number, chat: number, problem: string) =>
    assert.rejects(limits.check(user, chat), { problem });

  assert.equal(PICTURE_LIMITS.person, 10);
  await spend(10, 1, 1);
  await blocked(1, 1, "person");
  await blocked(1, 2, "person");
  await spend(10, 2, 1);
  await spend(10, 3, 1);
  await blocked(4, 1, "chat");
  for (const user of [11, 12, 13, 14, 15]) {
    // eslint-disable-next-line no-await-in-loop
    await spend(10, user, user);
  }
  await blocked(20, 20, "bot");
  now += 60_000;
  await limits.check(1, 1);
});
