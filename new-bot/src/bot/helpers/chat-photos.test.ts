import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_PHOTOS,
  photosBefore,
  photosOfAlbum,
  pickPhoto,
} from "./chat-photos.js";

const size = (id: string, width: number, height: number) => ({
  file_id: `file-${id}`,
  file_unique_id: id,
  width,
  height,
});
const photo = (id: number, date = 1000) => ({
  message_id: id,
  date,
  photo: [size(`p${id}`, 800, 600)],
});
const text = (id: number, date = 1000) => ({ message_id: id, date });
const part = (id: number, group = "g") => ({
  ...photo(id),
  media_group_id: group,
});
const ids = (photos: { id: string }[]) => photos.map(({ id }) => id);

test("pickPhoto takes the largest size up to 1280 px", () => {
  const sizes = [
    size("s", 90, 60),
    size("w", 2560, 1700),
    size("y", 1280, 850),
  ];
  assert.equal(pickPhoto(sizes)?.id, "y");
  assert.equal(pickPhoto([size("w", 2560, 1700)])?.id, "w");
  assert.equal(pickPhoto([]), undefined);
  assert.equal(sizes.length, 3);
});

test("photosBefore takes the photos sent right before the question", () => {
  const question = { id: 10, date: 1100 };
  assert.deepEqual(
    ids(photosBefore([photo(9), photo(8), text(7), photo(6)], question)),
    ["p8", "p9"],
  );
  assert.deepEqual(photosBefore([text(9), photo(8)], question), []);
  assert.deepEqual(photosBefore([photo(9, 700)], question), []);
  assert.deepEqual(
    ids(photosBefore([photo(11), text(10), photo(9)], question)),
    ["p9"],
  );
  const many = [9, 8, 7, 6, 5, 4].map((id) => photo(id));
  assert.equal(photosBefore(many, question).length, MAX_PHOTOS);
});

test("photosOfAlbum collects the whole album around the captioned photo", () => {
  assert.deepEqual(
    ids(photosOfAlbum([part(12), part(11), part(10), part(9, "x")], part(10))),
    ["p10", "p11", "p12"],
  );
  assert.deepEqual(ids(photosOfAlbum([], part(10))), ["p10"]);
});
