import assert from "node:assert/strict";
import { test } from "node:test";
import axios from "axios";
import { LinkError, readPage } from "./link-reader.js";

const worker = { url: "https://worker.test/", key: "secret" };
const link = "https://site.example/";

test("a page comes from the worker with the key and safe limits", async (t) => {
  const post = t.mock.method(axios, "post", async () => ({
    data: { ok: true, title: 5, text: "т".repeat(20_000), truncated: true },
  }));
  const page = await readPage(worker, link);
  assert.deepEqual(
    [page.url, page.title, page.text.length, page.truncated],
    [link, "", 8000, true],
  );
  const [url, body, extra] = post.mock.calls[0].arguments as unknown as [
    string,
    object,
    { headers: Record<string, string>; maxRedirects: number },
  ];
  assert.deepEqual([url, body], [worker.url, { url: link }]);
  assert.equal(extra.headers.Authorization, "Bearer secret");
  assert.equal(extra.maxRedirects, 0);
});

test("every failure gets its own reason", async (t) => {
  const cases: [unknown, string][] = [
    [{ ok: false, error: "blocked" }, "blocked"],
    [{ ok: false, error: "http_status", status: 403 }, "blocked"],
    [{ ok: false, error: "http_status", status: 404 }, "missing"],
    [{ ok: false, error: "http_status", status: 500 }, "failed"],
    [{ ok: false, error: "timeout" }, "timeout"],
    [{ ok: false, error: "unsupported_type" }, "notText"],
    [{ ok: false, error: "ip_address" }, "failed"],
    [{ ok: true, text: "мало" }, "empty"],
    ["<html>", "failed"],
    [undefined, "failed"],
    [new Error("down"), "failed"],
  ];
  for (const [data, problem] of cases) {
    const post = t.mock.method(axios, "post", async () => {
      if (data instanceof Error) {
        throw data;
      }
      return { data };
    });
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(readPage(worker, link), (error) => {
      assert.ok(error instanceof LinkError);
      assert.equal(error.problem, problem);
      return true;
    });
    post.mock.restore();
  }
});
