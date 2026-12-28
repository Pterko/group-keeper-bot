import assert from "node:assert/strict";
import { test } from "node:test";
import type { mongo } from "mongoose";
import { createDashboard } from "./server.js";

const PASSWORD = "correct horse battery";
const authorization = (password: string) =>
  `Basic ${Buffer.from(`any:${password}`).toString("base64")}`;

// Записывает, что спросили у базы
function fakeDatabase(asked: any[], fail = false) {
  const cursor = (name: string) => {
    const self = {
      project: (fields: object) => {
        asked.push({ name, fields });
        return self;
      },
      sort: () => self,
      limit: () => self,
      toArray: async () => {
        if (fail) {
          throw new Error("down");
        }
        return name === "llmRequests" ? [{ chatId: 7 }] : [];
      },
    };
    return self;
  };
  return {
    collection: (name: string) => ({
      find: (filter: object) => {
        asked.push({ name, filter });
        return cursor(name);
      },
      findOne: async () => null,
    }),
  } as unknown as mongo.Db;
}

test("nothing is served without the password", async () => {
  const asked: any[] = [];
  const server = await createDashboard(
    { dev: async () => fakeDatabase(asked) },
    PASSWORD,
  );
  const get = (url: string, header?: string) =>
    server.inject({ url, headers: header ? { authorization: header } : {} });
  for (const url of ["/", "/app.js", "/api/data", "/missing", "/health?x"]) {
    for (const header of [
      undefined,
      "Basic",
      "Bearer x",
      authorization(""),
      authorization("wrong"),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const response = await get(url, header);
      assert.equal(response.statusCode, 401, `${url} ${header}`);
    }
  }
  assert.deepEqual(asked, []);
  assert.equal((await get("/health")).statusCode, 200);
  const page = await get("/", authorization(PASSWORD));
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Keeperbot/);
  assert.match(
    String(page.headers["content-security-policy"]),
    /default-src 'none'/,
  );
});

test("one broken database does not hide the other, texts are never read", async () => {
  const asked: any[] = [];
  const server = await createDashboard(
    {
      prod: async () => fakeDatabase([], true),
      dev: async () => fakeDatabase(asked),
    },
    PASSWORD,
  );
  const response = await server.inject({
    url: "/api/data?after_dev=oops",
    headers: { authorization: authorization(PASSWORD) },
  });
  assert.equal(response.statusCode, 200);
  const { bots, limits } = response.json();
  assert.deepEqual(bots.prod, { failed: true });
  assert.deepEqual(bots.dev.records, [{ chatId: 7 }]);
  assert.equal(limits.bot, 180);
  assert.equal(limits.edits, 80);
  assert.deepEqual([...new Set(asked.map(({ name }) => name))].sort(), [
    "botStarts",
    "llmRequests",
  ]);
  const since = asked.find(({ filter }) => filter?.finishedAt).filter.finishedAt
    .$gt;
  assert.ok(Date.now() - since.getTime() > 60 * 24 * 60 * 60 * 1000);

  // У каждого бота своё время, будущее обрезается до нынешнего
  asked.length = 0;
  const known = Date.now() - 60_000;
  const sinceOf = async (query: string) => {
    await server.inject({
      url: `/api/data?${query}`,
      headers: { authorization: authorization(PASSWORD) },
    });
    return asked.filter(({ filter }) => filter?.finishedAt).at(-1).filter
      .finishedAt.$gt;
  };
  assert.equal(
    (await sinceOf(`after_prod=0&after_dev=${known}`)).getTime(),
    known,
  );
  assert.ok((await sinceOf("after_dev=9e99")).getTime() <= Date.now());
});

test("a database that cannot be opened is reported, not fatal", async () => {
  const server = await createDashboard(
    {
      prod: async () => {
        throw new Error("down");
      },
      dev: async () => fakeDatabase([]),
    },
    PASSWORD,
  );
  const response = await server.inject({
    url: "/api/data",
    headers: { authorization: authorization(PASSWORD) },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().bots.prod, { failed: true });
  assert.equal(response.json().bots.dev.failed, undefined);
});
