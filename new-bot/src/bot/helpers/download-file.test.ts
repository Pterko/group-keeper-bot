import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import downloadFile from "./download-file.js";

const server = createServer((request, response) => {
  if (request.url === "/ok") {
    response.end("video");
  } else if (request.url === "/missing") {
    response.writeHead(404).end();
  } else {
    // Обещали 100 байт, отдали 3: дальше обрыв или тишина
    response.writeHead(200, { "content-length": 100 });
    response.write("abc", () => {
      if (request.url === "/broken") {
        response.destroy();
      }
    });
  }
});
let base = "";

before(async () => {
  await fs.mkdir(path.join(os.tmpdir(), "yt-dlp-temp"), { recursive: true });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

test("a file is downloaded", async () => {
  const file = await downloadFile(`${base}/ok`);
  assert.equal(await fs.readFile(file, "utf8"), "video");
  await fs.rm(file);
});

test("a failed download ends with an error instead of hanging", async () => {
  await assert.rejects(downloadFile(`${base}/missing`), /404/);
  await assert.rejects(downloadFile(`${base}/broken`));
  await assert.rejects(downloadFile(`${base}/silent`, { timeout: 300 }));
});
