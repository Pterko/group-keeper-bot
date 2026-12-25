import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Bot, InputFile } from "grammy";
import type { Context } from "#root/bot/context.js";

const REEL = "https://www.instagram.com/reel/TEST/";

// One server plays loadvidapi, Cobalt and the CDN
let base: string;
let requests: string[];
let isLoadVidApiFileAlive: boolean;
let doesLoadVidApiSucceed: boolean;
const server = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.url === "/jobs") {
    json(201, { jobId: "1", status: "PENDING" });
  } else if (req.url === "/jobs/1") {
    json(200, doesLoadVidApiSucceed
      ? { jobId: "1", status: "COMPLETED", resultUrl: `${base}/lvapi.mp4` }
      : { jobId: "1", status: "FAILED", lastError: "not found" });
  } else if (req.url === "/cobalt") {
    json(200, { status: "tunnel", url: `${base}/cobalt.mp4` });
  } else if (req.url === "/cobalt.mp4" || (req.url === "/lvapi.mp4" && isLoadVidApiFileAlive)) {
    res.end("video");
  } else {
    json(404, {});
  }
});

describe("sending a video", () => {
  let bot: Bot<Context>;
  let calls: { method: string; payload: any }[];
  let doesTelegramTakeUrl: boolean;
  let dir: string;

  before(async () => {
    await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "download-video-"));
    // Settings are read on import
    Object.assign(process.env, {
      TMPDIR: dir,
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      BOT_TOKEN: "1:test",
      YT_API_KEY: "x",
      MONGODB_URI: "mongodb://127.0.0.1:1/x",
      MEDIA_STORAGE_GROUP_ID: "77",
      COBALT_API_URL: `${base}/cobalt`,
      COBALT_PROXIED_API_URL: `${base}/cobalt`,
      LOADVIDAPI_URL: base,
      LOADVIDAPI_TOKEN: "x",
      // The image is built and tested without ffmpeg, any existing file will do
      FFMPEG_PATH: process.execPath,
      FFPROBE_PATH: process.execPath,
      NEW_RELIC_ENABLED: "false",
      NEW_RELIC_NO_CONFIG_FILE: "true",
      NEW_RELIC_LOG_ENABLED: "false",
    });
    const { downloadVideoFeature } = await import("./download-video.js");
    const { logger } = await import("#root/logger.js");

    bot = new Bot<Context>("1:test", {
      botInfo: { id: 1, is_bot: true, first_name: "b", username: "b" } as any,
    });
    bot.api.config.use((async (_previous: unknown, method: string, payload: any) => {
      calls.push({ method, payload });
      const media = payload.video ?? payload.media?.media;
      if (typeof media === "string" && media.startsWith("http") && !doesTelegramTakeUrl) {
        return { ok: false, error_code: 400, description: "Bad Request: failed to get HTTP URL content" };
      }
      if (/<br/.test(payload.media?.caption ?? payload.caption ?? "")) {
        return { ok: false, error_code: 400, description: "Bad Request: can't parse entities: Unsupported start tag \"br\"" };
      }
      return { ok: true, result: method === "sendVideo" ? { video: { file_id: "stored" } } : true };
    }) as any);
    bot.use((ctx, next) => {
      Object.assign(ctx, { logger, triggeredFeatures: [] });
      return next();
    });
    bot.use(downloadVideoFeature);
  });
  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => {
    assert.deepEqual(fs.readdirSync(path.join(dir, "yt-dlp-temp")), [], "temporary files must not stay");
  });
  beforeEach(() => {
    requests = [];
    calls = [];
    isLoadVidApiFileAlive = true;
    doesLoadVidApiSucceed = true;
    doesTelegramTakeUrl = true;
  });

  const sendReel = async () => {
    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 5, date: 1, chat: { id: 9, type: "private", first_name: "x" },
        from: { id: 9, is_bot: false, first_name: "x" },
        text: REEL, entities: [{ type: "url", offset: 0, length: REEL.length }],
      },
    } as any);
    return calls.filter(({ method }) => method === "sendVideo").map(({ payload }) => payload);
  };

  test("gives Telegram the URL and does not download the file", async () => {
    const sent = await sendReel();

    assert.deepEqual(sent.map(({ video }) => video), [`${base}/lvapi.mp4`]);
    assert.match(sent[0].caption, /ig \(lvapi\)/);
    assert.ok(!requests.includes("GET /lvapi.mp4"));
  });

  test("uploads the file when Telegram refuses the URL", async () => {
    doesTelegramTakeUrl = false;
    const sent = await sendReel();

    assert.equal(sent.length, 2);
    assert.ok(sent[1].video instanceof InputFile);
    assert.equal(sent[1].supports_streaming, true);
    assert.match(sent[1].caption, /ig \(lvapi\)/);
    assert.equal(requests.filter((request) => request === "GET /lvapi.mp4").length, 1);
    assert.ok(!requests.includes("POST /cobalt"));
  });

  test("goes through the old chain when the loadvidapi file is gone", async () => {
    doesTelegramTakeUrl = false;
    isLoadVidApiFileAlive = false;
    const sent = await sendReel();

    assert.equal(sent.length, 2);
    assert.ok(sent[1].video instanceof InputFile);
    assert.doesNotMatch(sent[1].caption, /lvapi/);
    assert.equal(requests.filter((request) => request === "POST /jobs").length, 1);
    assert.ok(requests.includes("GET /cobalt.mp4"));
  });

  test("gives Telegram the Cobalt URL when loadvidapi fails", async () => {
    doesLoadVidApiSucceed = false;
    const sent = await sendReel();

    assert.deepEqual(sent.map(({ video }) => video), [`${base}/cobalt.mp4`]);
  });

  const chooseInlineResult = async () => {
    await bot.handleUpdate({
      update_id: 2,
      chosen_inline_result: {
        result_id: "download-video-3f0e4b52-1c1d-4c5e-9a57-6f1d2c3b4a59",
        from: { id: 9, is_bot: false, first_name: "x" }, query: REEL, inline_message_id: "in",
      },
    } as any);
    // The bot does not wait for this work
    for (let i = 0; i < 100 && !calls.some(({ payload }) => payload.media?.media === "stored" || payload.text); i += 1) {
      if (doesTelegramTakeUrl && calls.length > 0) break;
      await new Promise((resolve) => void setTimeout(resolve, 20));
    }
    return calls.map(({ method, payload }) => [method, payload.media?.media ?? typeof payload.video]);
  };

  test("inline: gives Telegram the URL", async () => {
    assert.deepEqual(await chooseInlineResult(), [["editMessageMedia", `${base}/lvapi.mp4`]]);
  });

  test("inline: uploads the file from the old chain when nothing else works", async () => {
    doesTelegramTakeUrl = false;
    isLoadVidApiFileAlive = false;

    assert.deepEqual(await chooseInlineResult(), [
      ["editMessageMedia", `${base}/lvapi.mp4`],
      ["sendVideo", "object"],
      ["editMessageMedia", "stored"],
    ]);
    assert.ok(requests.includes("GET /cobalt.mp4"));
    // Gives the bot time to complain about a refused edit
    await new Promise((resolve) => void setTimeout(resolve, 50));
    assert.deepEqual(calls.filter(({ payload }) => payload.text), []);
  });
});
