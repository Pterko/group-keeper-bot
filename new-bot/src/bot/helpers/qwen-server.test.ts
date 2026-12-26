import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { agentFor, checkQwen, postToQwen } from "./qwen-server.js";

// Ключи для проверки делаем на месте: в открытом репозитории им не место
const folder = mkdtempSync(join(tmpdir(), "qwen-server-"));
function certificate(name: string, host = "gateway.internal") {
  const key = join(folder, `${name}.key`);
  const cert = join(folder, `${name}.crt`);
  execFileSync(
    "openssl",
    `req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=${host} -addext subjectAltName=DNS:${host} -keyout ${name}.key -out ${name}.crt`.split(
      " ",
    ),
    {
      cwd: folder,
      stdio: "ignore",
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
const line = (cert: Buffer) => cert.toString("base64");

const seen: { path?: string; name?: string | false; key?: string }[] = [];
let abandoned = 0;
let ours: ReturnType<typeof certificate>;
let server: https.Server;
let url: string;

before(async () => {
  ours = certificate("ours");
  server = https.createServer(ours, (request, response) => {
    seen.push({
      path: request.url,
      name: (request.socket as unknown as { servername: string }).servername,
      key: request.headers.authorization,
    });
    request.on("data", (chunk) => {
      if (!String(chunk).includes("slow")) {
        response.end('{"choices":[]}');
      }
    });
    response.on("close", () => {
      abandoned += response.writableEnded ? 0 : 1;
    });
    if (request.method === "GET") {
      response.end("{}");
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(folder, { recursive: true });
});

test("the pinned gateway is reached by address under its own name", async () => {
  const agent = agentFor(url, line(ours.cert));
  assert.deepEqual(await postToQwen({ url, key: "k", agent }, {}), {
    choices: [],
  });
  await checkQwen({ url, key: "k", agent });
  assert.deepEqual(
    seen.map(({ path, name, key }) => [path, name, key]),
    [
      ["/v1/chat/completions", "gateway.internal", "Bearer k"],
      ["/health", "gateway.internal", "Bearer k"],
    ],
  );
});

test("a proxy from the environment sees neither the key nor the text", async (t) => {
  let proxied = 0;
  const proxy = http.createServer((_request, response) => {
    proxied += 1;
    response.end("{}");
  });
  await new Promise<void>((resolve) => {
    proxy.listen(0, "127.0.0.1", resolve);
  });
  const { port } = proxy.address() as AddressInfo;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${port}`;
  t.after(() => {
    delete process.env.HTTPS_PROXY;
    proxy.close();
  });
  const target = { url, key: "k", agent: agentFor(url, line(ours.cert)) };
  assert.deepEqual(await postToQwen(target, {}), { choices: [] });
  await checkQwen(target);
  assert.equal(proxied, 0);
});

test("any other certificate gets neither the key nor the text", async () => {
  seen.length = 0;
  const { cert } = certificate("other");
  const agent = agentFor(url, line(cert));
  await assert.rejects(postToQwen({ url, key: "k", agent }, {}));
  await assert.rejects(checkQwen({ url, key: "k", agent }));
  await assert.rejects(postToQwen({ url, key: "k" }, {})); // сертификат не задан
  assert.equal(seen.length, 0);
});

test("a late answer is abandoned, so the model stops working on it", async () => {
  abandoned = 0;
  const target = { url, key: "k", agent: agentFor(url, line(ours.cert)) };
  await assert.rejects(
    postToQwen(target, { slow: true }, undefined, 300),
    { code: "ECONNABORTED" }, // так его узнаёт журнал бота
  );
  await assert.rejects(
    postToQwen(target, { slow: true }, AbortSignal.timeout(300)),
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 100);
  });
  assert.equal(abandoned, 2);
});

test("a wrong certificate setting is noticed at once", () => {
  assert.throws(() => agentFor(url, "мусор"), /not a certificate/);
  assert.throws(
    () => agentFor("http://home.example:1", line(ours.cert)),
    /must start with https/,
  );
});

test("without a certificate the old plain address still works", async () => {
  const plain = http.createServer((_request, response) => response.end("{}"));
  await new Promise<void>((resolve) => {
    plain.listen(0, "127.0.0.1", resolve);
  });
  const { port } = plain.address() as AddressInfo;
  assert.deepEqual(
    await postToQwen({ url: `http://127.0.0.1:${port}`, key: "k" }, {}),
    {},
  );
  plain.close();
});
