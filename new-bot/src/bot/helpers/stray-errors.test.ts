import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setTestEnvironment } from "#root/bot/features/llama-test-bot.js";

setTestEnvironment();

const program = fileURLToPath(
  new URL("stray-errors-test-run.ts", import.meta.url),
);

const run = (mode: string) =>
  spawnSync(process.execPath, ["--import", "tsx", program, mode], {
    encoding: "utf8",
    timeout: 60_000,
    // При падении OpenCV выводит весь свой код, это 10 МБ
    maxBuffer: 64 * 1024 * 1024,
  });

test("OpenCV kills the process on a stray error, the guard keeps it", () => {
  const bare = run("bare");
  assert.equal(bare.error, undefined);
  assert.doesNotMatch(bare.stdout, /still alive/);
  assert.match(bare.stderr.slice(-5000), /CHAT_WRITE_FORBIDDEN/);
  assert.notEqual(bare.status, 0);

  const guarded = run("guarded");
  assert.equal(guarded.status, 0, guarded.stderr.slice(-500));
  assert.match(guarded.stdout, /still alive/);
  assert.match(guarded.stdout, /unhandled rejection.*CHAT_WRITE_FORBIDDEN/);
});
