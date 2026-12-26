import assert from "node:assert/strict";
import https from "node:https";
import { test } from "node:test";
import axios, { AxiosError, CanceledError, type AxiosResponse } from "axios";
import { createCanvas, loadImage } from "canvas";
import { drawNewPicture } from "./home-drawing.js";

const home = {
  url: "https://home.example:1",
  key: "home-secret",
  agent: new https.Agent(),
};
const account = { accountId: "acc", token: "cf-secret" };
const png = createCanvas(832, 1248).toBuffer("image/png");
const cloudflare = {
  data: { result: { image: Buffer.from("jpeg").toString("base64") } },
};

test("a new picture is drawn at home and becomes a JPEG", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({ data: png }));
  const picture = await drawNewPicture(home, account, "лиса", "portrait", () =>
    assert.fail("home works"),
  );
  assert.equal(picture.readUInt16BE(0), 0xff_d8);
  const image = await loadImage(picture);
  assert.deepEqual([image.width, image.height], [832, 1248]);
  assert.equal(post.mock.callCount(), 1);
  const [url, body, options] = post.mock.calls[0].arguments as unknown as [
    string,
    object,
    Record<string, unknown>,
  ];
  assert.equal(url, "https://home.example:1/v1/draw");
  assert.deepEqual(body, { description: "лиса", format: "portrait" });
  assert.equal(options.httpsAgent, home.agent);
  assert.deepEqual(options.headers, { Authorization: "Bearer home-secret" });
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.proxy, false);
  assert.equal(options.maxRedirects, 0);
});

test("an unknown shape becomes a square", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({ data: png }));
  await drawNewPicture(home, account, "лиса", "круглая", () => {});
  const body = post.mock.calls[0].arguments[1] as unknown as { format: string };
  assert.equal(body.format, "square");
});

test("Cloudflare draws when home cannot", async (t) => {
  for (const [answer, reason] of [
    [
      new AxiosError("bad", "ERR_BAD_RESPONSE", undefined, undefined, {
        status: 503,
      } as AxiosResponse),
      "HTTP 503",
    ],
    [new AxiosError("no way", "ECONNREFUSED"), "ECONNREFUSED"],
    [new CanceledError(), "ERR_CANCELED"],
    [{ data: createCanvas(2064, 16).toBuffer("image/png") }, "no picture"],
    [{ data: Buffer.from("не картинка") }, "no picture"],
  ] as const) {
    const answers: unknown[] = [answer, cloudflare];
    const post = t.mock.method(axios, "post", async () => {
      const next = answers.shift();
      if (next instanceof Error) {
        throw next;
      }
      return next;
    });
    const reasons: string[] = [];
    // eslint-disable-next-line no-await-in-loop
    const picture = await drawNewPicture(
      home,
      account,
      "лиса",
      "square",
      (why) => reasons.push(why),
    );
    assert.equal(picture.toString(), "jpeg");
    assert.deepEqual(reasons, [reason]);
    assert.match(String(post.mock.calls[1].arguments[0]), /cloudflare/);
    post.mock.restore();
  }
});

test("without a home server Cloudflare draws at once", async (t) => {
  const post = t.mock.method(axios, "post", async () => cloudflare);
  await drawNewPicture(undefined, account, "лиса", "square", () =>
    assert.fail("nothing to fail"),
  );
  assert.equal(post.mock.callCount(), 1);
});
