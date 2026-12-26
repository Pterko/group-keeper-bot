import assert from "node:assert/strict";
import { test } from "node:test";
import { AxiosError } from "axios";
import { setTestEnvironment } from "#root/bot/features/llama-test-bot.js";

setTestEnvironment();
const { botStartModel, botStateModel, llmTextModel } = await import(
  "#root/models/llmRecords.js"
);
const { EmptyAnswerError, failReasonOf, startHeartbeat, stopDeletingTexts } =
  await import("./llm-records.js");

test("failures are told apart", () => {
  const withStatus = (status: number) =>
    new AxiosError("x", "ERR", undefined, undefined, { status } as any);
  assert.equal(failReasonOf(new EmptyAnswerError()), "empty");
  assert.equal(failReasonOf(new AxiosError("x", "ECONNABORTED")), "timeout");
  assert.equal(
    failReasonOf(new AxiosError("x", "ECONNREFUSED")),
    "unreachable",
  );
  assert.equal(failReasonOf(withStatus(502)), "unreachable");
  assert.equal(failReasonOf(withStatus(429)), "unreachable");
  assert.equal(failReasonOf(withStatus(504)), "timeout");
  assert.equal(failReasonOf(withStatus(400)), "rejected");
  assert.equal(failReasonOf(new Error("x")), "other");
});

test("the heartbeat reports a model that stays silent, not a single miss", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const starts: any[] = [];
  const states: any[] = [];
  t.mock.method(botStartModel, "create", (async (start: any) => {
    starts.push(start);
  }) as any);
  t.mock.method(botStateModel, "updateOne", (async (_: any, change: any) => {
    states.push(change.$set);
  }) as any);
  const alive = [true, false, false, true];
  startHeartbeat(
    async () => alive.shift() ?? true,
    () => ({ unanswered: 1, oldestAskedAt: 5 }),
  );
  for (let index = 0; index < 4; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise(setImmediate);
    t.mock.timers.tick(30_000);
  }
  assert.equal(starts.length, 1);
  assert.deepEqual(
    states.slice(0, 4).map(({ modelDownSince }) => modelDownSince),
    [null, null, 1_030_000, null],
  );
  assert.equal(states[0].unanswered, 1);
  assert.equal(states[0].oldestAskedAt, 5);
});

test("the owner hears about a long failure once, and about its end", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  t.mock.method(botStartModel, "create", (async () => {}) as any);
  t.mock.method(botStateModel, "updateOne", (async () => {}) as any);
  // По одной проверке раз в 30 секунд: короткий обрыв, долгий сбой, миг жизни, конец
  const checks = [..."+--+-------+-++-----+"].map((mark) => mark === "+");
  const events: [boolean, number][] = [];
  startHeartbeat(
    async () => checks.shift() ?? true,
    () => ({ unanswered: 0 }),
    (isDown, since) => events.push([isDown, (since - 1_000_000) / 30_000]),
  );
  for (let index = 0; index < 22; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise(setImmediate);
    t.mock.timers.tick(30_000);
  }
  // Новый сбой начался меньше чем через 10 минут, о нём молчим
  assert.deepEqual(events, [
    [true, 4],
    [false, 4],
  ]);
});

test("the bot keeps trying until the database stops deleting texts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const codes = [undefined, 13, 27];
  const drop = t.mock.method(
    llmTextModel.collection,
    "dropIndex",
    (async () => {
      throw Object.assign(new Error("x"), { code: codes.shift() });
    }) as any,
  );
  await stopDeletingTexts();
  for (let index = 0; index < 4; index += 1) {
    t.mock.timers.tick(600_000);
    // eslint-disable-next-line no-await-in-loop
    await new Promise(setImmediate);
  }
  assert.equal(drop.mock.callCount(), 3);
});
