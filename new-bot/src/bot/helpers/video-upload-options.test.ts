import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { InputFile } from "grammy";
import { getVideoUploadOptions } from "./video-upload-options.js";

const run = promisify(execFile);
const ffmpegPath = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobePath = process.env.FFPROBE_PATH ?? "ffprobe";
const hasFfmpeg = [ffmpegPath, ffprobePath].every((bin) => spawnSync(bin, ["-version"]).status === 0);

function createLogger() {
  const warnings: unknown[] = [];
  return { warnings, warn: (msg: unknown) => void warnings.push(msg) };
}

async function readThumbnail(thumbnail: InputFile | undefined, dir: string) {
  assert.ok(thumbnail instanceof InputFile);
  const raw = await thumbnail.toRaw();
  assert.ok(raw instanceof Uint8Array);
  const file = path.join(dir, "thumb.jpg");
  fs.writeFileSync(file, raw);
  const { stdout } = await run(ffprobePath, [
    "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", file,
  ]);
  const [codec, width, height] = stdout.trim().split(",");
  return { codec, width: Number(width), height: Number(height), bytes: raw.length };
}

describe("getVideoUploadOptions", { skip: !hasFfmpeg && "ffmpeg is not installed" }, () => {
  let dir: string;
  let video: string;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "video-upload-options-"));
    video = path.join(dir, "video.mp4");
    await run(ffmpegPath, [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=10:duration=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video,
    ]);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("returns size, duration and a cover that fits Telegram limits", async () => {
    const logger = createLogger();
    const { thumbnail, ...options } = await getVideoUploadOptions(video, { ffmpegPath, ffprobePath, logger });

    assert.deepEqual(options, { supports_streaming: true, width: 720, height: 1280, duration: 3 });
    const cover = await readThumbnail(thumbnail, dir);
    assert.deepEqual([cover.codec, cover.width, cover.height], ["mjpeg", 180, 320]);
    assert.ok(cover.bytes < 200_000);
    assert.deepEqual(logger.warnings, []);
  });

  test("swaps width and height of a rotated video", async () => {
    const rotated = path.join(dir, "rotated.mp4");
    // ffmpeg 6+ has a dedicated option, older versions (Debian 12) only understand the tag
    await run(ffmpegPath, ["-v", "error", "-y", "-display_rotation", "90", "-i", video, "-c", "copy", rotated]).catch(() =>
      run(ffmpegPath, ["-v", "error", "-y", "-i", video, "-c", "copy", "-metadata:s:v:0", "rotate=90", rotated]),
    );

    const options = await getVideoUploadOptions(rotated, { ffmpegPath, ffprobePath, logger: createLogger() });

    assert.deepEqual([options.width, options.height], [1280, 720]);
    const cover = await readThumbnail(options.thumbnail, dir);
    assert.deepEqual([cover.width, cover.height], [320, 180]);
  });

  test("makes a cover for a video shorter than a second", async () => {
    const short = path.join(dir, "short.mp4");
    await run(ffmpegPath, ["-v", "error", "-i", video, "-t", "0.3", "-preset", "ultrafast", short]);

    const options = await getVideoUploadOptions(short, { ffmpegPath, ffprobePath, logger: createLogger() });

    assert.equal(options.duration, 1);
    assert.ok(options.thumbnail);
  });

  test("makes a cover for a single picture with music", async () => {
    const picture = path.join(dir, "picture.mp4");
    const still = path.join(dir, "still.mp4");
    await run(ffmpegPath, ["-v", "error", "-i", video, "-frames:v", "1", "-preset", "ultrafast", picture]);
    await run(ffmpegPath, [
      "-v", "error", "-i", picture, "-f", "lavfi", "-i", "sine=duration=5",
      "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", still,
    ]);

    const options = await getVideoUploadOptions(still, { ffmpegPath, ffprobePath, logger: createLogger() });

    assert.equal(options.duration, 5);
    assert.ok(options.thumbnail);
  });

  test("keeps size and duration when the cover cannot be made", async () => {
    const logger = createLogger();
    const options = await getVideoUploadOptions(video, { ffmpegPath: "/nonexistent/ffmpeg", ffprobePath, logger });

    assert.deepEqual(options, { supports_streaming: true, width: 720, height: 1280, duration: 3 });
    assert.equal(logger.warnings.length, 1);
  });

  test("never throws for a file that is not a video", async () => {
    const broken = path.join(dir, "broken.mp4");
    fs.writeFileSync(broken, "not a video");
    const logger = createLogger();

    assert.deepEqual(await getVideoUploadOptions(broken, { ffmpegPath, ffprobePath, logger }), { supports_streaming: true });
    assert.equal(logger.warnings.length, 1);
  });
});
