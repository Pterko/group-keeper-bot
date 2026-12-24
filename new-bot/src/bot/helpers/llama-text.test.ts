import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewForDialog, trimAnswer } from "./llama-text.js";

test("trimAnswer cuts at a whole sentence within the limit", () => {
  const sentence = "Это предложение ровно такое. ";
  const long = sentence.repeat(40);
  const cut = trimAnswer(long, "stop", 500);
  assert.ok(cut.length <= 500 && cut.length > 450);
  assert.ok(cut.endsWith("такое."));
  assert.equal(trimAnswer(" Короткий ответ ", "stop", 500), "Короткий ответ");
  assert.equal(trimAnswer("Готово. А тут обор", "length", 500), "Готово.");
  assert.equal(trimAnswer("ы".repeat(600), "stop", 500).length, 500);
  assert.equal(
    trimAnswer(`${"ы".repeat(499)}😀`, "stop", 500),
    "ы".repeat(499),
  );
});

test("isNewForDialog", () => {
  const started = { afterId: 10, beforeId: 20 };
  assert.equal(isNewForDialog({ id: 10, isOwn: false }, started), false);
  assert.equal(isNewForDialog({ id: 11, isOwn: false }, started), true);
  assert.equal(isNewForDialog({ id: 12, isOwn: true }, started), false);
  assert.equal(isNewForDialog({ id: 20, isOwn: false }, started), false);
  assert.equal(isNewForDialog({ id: 21, isOwn: false }, started), false);
  const fresh = { afterId: 0, beforeId: 20 };
  assert.equal(isNewForDialog({ id: 5, isOwn: true }, fresh), true);
  assert.equal(isNewForDialog({ id: 21, isOwn: false }, fresh), false);
});
