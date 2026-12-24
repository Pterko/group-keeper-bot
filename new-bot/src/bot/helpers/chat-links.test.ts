import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hiddenLinksOf,
  linksOf,
  pickLink,
  type MessageWithLinks,
} from "./chat-links.js";

const text = "🙂 смотри site.example/a и тут";
const message = {
  text,
  entities: [
    { type: "url", offset: text.indexOf("site"), length: 14 },
    { type: "text_link", offset: 27, length: 3, url: "https://hid.example/x" },
    { type: "bold", offset: 0, length: 2 },
  ],
} as MessageWithLinks;

test("links are taken from the message markup", () => {
  assert.deepEqual(linksOf(message), [
    "https://site.example/a",
    "https://hid.example/x",
  ]);
  assert.deepEqual(hiddenLinksOf(message), ["https://hid.example/x"]);
  assert.deepEqual(linksOf(), []);
  assert.deepEqual(linksOf({ text: "https://no.example/entity" }), []);
  assert.deepEqual(
    linksOf({
      caption: "http://c.example",
      caption_entities: [{ type: "url", offset: 0, length: 16 }],
    }),
    ["http://c.example"],
  );
});

test("only links from the chat can be opened", () => {
  const known = [
    "https://ru.wikipedia.org/wiki/Борщ#Рецепт",
    "https://site.example/?a=1&b=2",
  ];
  const pick = (wanted: string, inQuestion: string[] = []) =>
    pickLink(wanted, known, inQuestion);
  assert.equal(
    pick("https://ru.wikipedia.org/wiki/%D0%91%D0%BE%D1%80%D1%89"),
    known[0],
  );
  assert.equal(pick("https://site.example/?a=1&amp;b=2"), known[1]);
  assert.equal(pick("site.example/?a=1&b=2"), known[1]);
  assert.equal(pick("https://site.example/?a=1&b=секрет"), undefined);
  assert.equal(pick("https://evil.example/?d=переписка"), undefined);
  assert.equal(pick("не ссылка"), undefined);
  // Опечатка модели: открываем то, что написал человек, а не то, что написала она
  assert.equal(pick("https://site.example/oops", [known[1]]), known[1]);
  assert.equal(pick("https://site.example/oops", known), undefined);
});
