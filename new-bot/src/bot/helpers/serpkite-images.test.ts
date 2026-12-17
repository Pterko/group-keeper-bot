import assert from "node:assert/strict";
import { test } from "node:test";
import axios from "axios";
import { searchSerpKiteImages } from "./serpkite-images.js";

test("SerpKite skips image search unless the account is on the Free plan", async (t) => {
  const account = t.mock.method(axios, "get", async () => ({ data: {} }));
  const search = t.mock.method(axios, "post", async () => {
    assert.fail("The image search must not run");
  });
  for (const data of [{ plan: "paid" }, {}]) {
    account.mock.mockImplementationOnce(async () => ({ data }));
    await assert.rejects(searchSerpKiteImages("коты", "test-key", 21), /requires the Free plan/);
  }

  assert.equal(search.mock.callCount(), 0);
});

test("SerpKite uses one page and returns original URLs with thumbnails as fallback", async (t) => {
  const account = t.mock.method(axios, "get", async () => ({
    data: { plan: "free", monthly_spend_cap: null, key: { credit_limit: null } },
  }));
  const search = t.mock.method(axios, "post", async () => ({
    data: {
      results: [
        { image_url: "https://example.com/cat.jpg", thumbnail_url: "https://example.com/cat-thumb.jpg" },
        { image_url: null, thumbnail_url: "https://example.com/other-thumb.jpg" },
        { image_url: "data:image/gif;base64,AAAA" },
        { image_url: "https://example.com/cat.jpg" },
      ],
    },
  }));

  assert.deepEqual(await searchSerpKiteImages("коты", "test-key", 21), [
    "https://example.com/cat.jpg",
    "https://example.com/other-thumb.jpg",
  ]);
  assert.equal(account.mock.callCount(), 1);
  assert.equal(search.mock.callCount(), 1);
  assert.deepEqual(search.mock.calls[0].arguments.slice(0, 2), [
    "https://api.serpkite.com/v1/images",
    { q: "коты", engine: "google", page: 1, num: 21 },
  ]);
});
