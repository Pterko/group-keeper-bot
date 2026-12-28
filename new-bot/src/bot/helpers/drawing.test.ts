import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, loadImage } from "canvas";
import axios, { AxiosError, type AxiosResponse } from "axios";
import { DrawingError, drawPicture, preparePhoto } from "./drawing.js";
import { EDIT_LIMITS, PICTURE_LIMITS } from "./picture-quota.js";
import { PictureLimits } from "./picture-limits.js";

const account = { accountId: "acc", token: "cf-secret" };

test("drawPicture sends only the description and returns the image", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({
    data: { result: { image: Buffer.from("jpeg").toString("base64") } },
  }));
  const picture = await drawPicture(account, "лиса", "square");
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

test("a new picture gets the requested format and never costs more", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({
    data: { result: { image: "anBlZw==" } },
  }));
  for (const [format, width, height] of [
    ["portrait", 832, 1248],
    ["landscape", 1248, 832],
    ["круглая", 1024, 1024],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop
    await drawPicture(account, "лиса", format);
    const form = post.mock.calls.at(-1)!.arguments[1] as unknown as FormData;
    assert.equal(form.get("width"), String(width));
    assert.equal(form.get("height"), String(height));
    assert.ok(width * height <= 1024 * 1024);
  }
});

const photo = (width: number, height: number) =>
  createCanvas(width, height).toDataURL("image/jpeg");

test("a photo to edit is shrunk below 512 px and keeps its proportions", async (t) => {
  for (const [width, height, outWidth, outHeight] of [
    [1280, 960, 1184, 880],
    [600, 1280, 704, 1488],
    [400, 300, 1184, 880],
    [2000, 100, 1776, 592],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const prepared = await preparePhoto(photo(width, height));
    // eslint-disable-next-line no-await-in-loop
    const source = await loadImage(prepared.jpeg);
    assert.ok(Math.max(source.width, source.height) <= 500);
    assert.deepEqual([prepared.width, prepared.height], [outWidth, outHeight]);
  }

  const post = t.mock.method(axios, "post", async () => ({
    data: { result: { image: "anBlZw==" } },
  }));
  await drawPicture(account, "надень колпак", "portrait", photo(1280, 960));
  const form = post.mock.calls[0].arguments[1] as unknown as FormData;
  assert.match(String(form.get("prompt")), /^надень колпак\nKeep everything/);
  assert.equal(form.get("width"), "1184");
  assert.equal((form.get("input_image_0") as File).type, "image/jpeg");
});

test("drawPicture explains failures without the key", async (t) => {
  for (const [status, problem, message] of [
    [429, "failed", "limit"],
    [400, "refused", "Input prompt contains NSFW content"],
    [400, "failed", "Invalid image size"],
    [500, "failed", "oops"],
    [401, "failed", "auth"],
  ] as const) {
    const post = t.mock.method(axios, "post", async () => {
      throw new AxiosError("bad", "ERR", undefined, undefined, {
        status,
        data: { errors: [{ code: 7, message }] },
      } as AxiosResponse);
    });
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(drawPicture(account, "x", "square"), (error: DrawingError) => {
      assert.equal(error.problem, problem);
      assert.doesNotMatch(error.message, /cf-secret/);
      return true;
    });
    post.mock.restore();
  }
});

test("a flagged new picture is drawn once more, asking for a decent one", async (t) => {
  const flagged = (message: string) =>
    new AxiosError("bad", "ERR", undefined, undefined, {
      status: 400,
      data: { errors: [{ code: 3030, message }] },
    } as AxiosResponse);
  const output = "Your output has been flagged. Please choose another prompt";
  const image = { data: { result: { image: "anBlZw==" } } };
  for (const { answers, source, calls, isDrawn } of [
    { answers: [flagged(output), image], calls: 2, isDrawn: true },
    { answers: [flagged(output), flagged(output)], calls: 2, isDrawn: false },
    { answers: [flagged("Input flagged")], calls: 1, isDrawn: false },
    {
      answers: [flagged(output)],
      source: photo(400, 300),
      calls: 1,
      isDrawn: false,
    },
  ]) {
    const post = t.mock.method(axios, "post", async () => {
      const answer = answers.shift();
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    });
    const drawing = drawPicture(account, "лиса", "portrait", source);
    // eslint-disable-next-line no-await-in-loop
    await (isDrawn
      ? drawing
      : assert.rejects(drawing, { problem: "refused" }));
    assert.equal(post.mock.callCount(), calls);
    if (calls === 2) {
      const form = post.mock.calls[1].arguments[1] as unknown as FormData;
      assert.match(String(form.get("prompt")), /^лиса\nEveryone is fully dressed/);
      assert.equal(form.get("width"), "832");
    }
    post.mock.restore();
  }
});

test("an edit over the free Cloudflare quota is not the end of new pictures", async (t) => {
  t.mock.method(axios, "post", async () => {
    throw new AxiosError("bad", "ERR", undefined, undefined, {
      status: 429,
      data: {},
    } as AxiosResponse);
  });
  await assert.rejects(
    drawPicture(account, "колпак", "square", photo(400, 300)),
    { problem: "edits" },
  );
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
  const spend = async (
    times: number,
    user: number,
    chat: number,
    isEdit = false,
  ) => {
    for (let index = 0; index < times; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      await limits.check(user, chat, isEdit);
      // eslint-disable-next-line no-await-in-loop
      await limits.spend(user, chat, isEdit);
    }
  };
  const blocked = (user: number, chat: number, problem: string) =>
    assert.rejects(limits.check(user, chat, problem === "edits"), { problem });

  assert.deepEqual(PICTURE_LIMITS, { person: 30, chat: 80, bot: 180 });
  await spend(30, 1, 1);
  await blocked(1, 1, "person");
  await blocked(1, 2, "person");
  await spend(30, 2, 1);
  await spend(20, 3, 1);
  await blocked(4, 1, "chat");
  for (const user of [11, 12, 13]) {
    // eslint-disable-next-line no-await-in-loop
    await spend(30, user, user);
  }
  await spend(10, 14, 14);
  await blocked(20, 20, "bot");

  // Правки считаются отдельно, со своими числами
  assert.deepEqual(EDIT_LIMITS, { person: 10, chat: 30, bot: 80 });
  await spend(10, 1, 1, true);
  await blocked(1, 2, "edits");
  await spend(10, 2, 1, true);
  await spend(10, 3, 1, true);
  await blocked(4, 1, "edits");
  for (const user of [11, 12, 13, 14, 15]) {
    // eslint-disable-next-line no-await-in-loop
    await spend(10, user, user, true);
  }
  await blocked(20, 20, "edits");

  now += 60_000;
  await limits.check(1, 1, false);
  await limits.check(1, 1, true);
});
