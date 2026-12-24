import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { openerOf } from "./database.js";

test("a database that was down at first is opened again later", async (t) => {
  let isUp = false;
  const clients = new Set<unknown>();
  t.mock.method(
    mongoose.mongo.MongoClient.prototype,
    "connect",
    async function connect(this: mongoose.mongo.MongoClient) {
      clients.add(this);
      if (!isUp) {
        throw new Error("down");
      }
      return this;
    },
  );
  const { open, close } = openerOf("mongodb://127.0.0.1:1/numbers");

  await assert.rejects(open(), /down/);
  await assert.rejects(open(), /down/);
  assert.equal(clients.size, 2, "сломанный клиент второй раз не берётся");

  isUp = true;
  const [first] = await Promise.all([open(), open()]);
  assert.equal(first.databaseName, "numbers");
  assert.equal(clients.size, 3, "одновременные запросы делят одного клиента");
  await close();
});
