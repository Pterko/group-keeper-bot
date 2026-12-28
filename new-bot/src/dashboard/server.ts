import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import fastify from "fastify";
import type { mongo } from "mongoose";
import {
  EDIT_LIMITS,
  FREE_PICTURES,
  PICTURE_LIMITS,
} from "#root/bot/helpers/picture-quota.js";
import type { OpenDatabase } from "./database.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// Выбранные 30 дней и столько же до них для сравнения
const KEPT_DAYS = 61;
const MAX_RECORDS = 100_000;
const QUERY_TIMEOUT_MS = 10_000;

// Перечислены поля, которые видит страница: новое поле само сюда не попадёт
const REQUEST_FIELDS = [
  "chatId",
  "chatTitle",
  "isPrivate",
  "userId",
  "userName",
  "own",
  "askedAt",
  "startedAt",
  "finishedAt",
  "modelMs",
  "kind",
  "fail",
  "drawProblem",
  "linkProblem",
  "retried",
  "picture",
  "cloudflare",
  "cachedTokens",
  "promptTokens",
  "completionTokens",
  "readMs",
  "writeMs",
  "newDialog",
  "trimmed",
];

const PAGE_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
} as const;

async function readBot(database: mongo.Db, since: number) {
  const options = { maxTimeMS: QUERY_TIMEOUT_MS };
  const [records, starts, state] = await Promise.all([
    database
      .collection("llmRequests")
      // silent: бот решил, что ответа от него не ждут
      .find(
        { finishedAt: { $gt: new Date(since) }, kind: { $ne: "silent" } },
        options,
      )
      .project(Object.fromEntries(REQUEST_FIELDS.map((field) => [field, 1])))
      .sort({ finishedAt: -1 })
      .limit(MAX_RECORDS)
      .toArray(),
    database
      .collection("botStarts")
      .find({}, options)
      .project({ _id: 0, at: 1, version: 1 })
      .sort({ at: -1 })
      .limit(1000)
      .toArray(),
    database.collection("botState").findOne({ _id: "bot" as never }, options),
  ]);
  return { records: records.reverse(), starts: starts.reverse(), state };
}

const digest = (text: string) => createHash("sha256").update(text).digest();

export async function createDashboard(
  bots: Record<string, OpenDatabase>,
  password: string,
  pageFolder = path.resolve("dashboard"),
) {
  const server = fastify({ logger: false });
  const expected = digest(password);
  const isAllowed = (header = "") => {
    const [scheme, credentials = ""] = header.split(" ");
    const pair = Buffer.from(credentials, "base64").toString();
    // Имя может быть любым, проверяется только пароль
    const given = pair.slice(pair.indexOf(":") + 1);
    return (
      scheme.toLowerCase() === "basic" &&
      timingSafeEqual(digest(given), expected)
    );
  };

  server.addHook("onRequest", async (request, reply) => {
    void reply.headers({
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    if (
      request.url !== "/health" &&
      !isAllowed(request.headers.authorization)
    ) {
      return reply
        .code(401)
        .header("WWW-Authenticate", 'Basic realm="Keeperbot", charset="UTF-8"')
        .send("Нужен пароль");
    }
  });

  server.setErrorHandler(async (error, _request, reply) => {
    console.error("request failed:", error.name);
    return reply.code(500).send({ error: "failed" });
  });

  server.get("/health", async () => ({ ok: true }));

  await Promise.all(
    Object.entries(PAGE_FILES).map(async ([url, [name, type]]) => {
      const content = await readFile(path.join(pageFolder, name));
      server.get(url, async (_request, reply) =>
        reply.type(type).send(content),
      );
    }),
  );

  // after_prod, after_dev: с какого времени странице нужны новые записи
  server.get<{ Querystring: Record<string, unknown> }>(
    "/api/data",
    async (request, reply) => {
      const now = Date.now();
      const entries = await Promise.all(
        Object.entries(bots).map(async ([name, open]) => {
          const after = Number(request.query[`after_${name}`]) || 0;
          const since = Math.max(
            Math.min(after, now),
            now - KEPT_DAYS * DAY_MS,
          );
          try {
            return [name, await readBot(await open(), since)];
          } catch (error) {
            console.error(
              `database of ${name} failed:`,
              error instanceof Error ? error.name : "unknown",
            );
            return [name, { failed: true }];
          }
        }),
      );
      const body = JSON.stringify({
        now,
        limits: {
          ...PICTURE_LIMITS,
          edits: EDIT_LIMITS.bot,
          free: FREE_PICTURES,
        },
        bots: Object.fromEntries(entries),
      });
      void reply.type("application/json; charset=utf-8");
      if (!/\bgzip\b/.test(String(request.headers["accept-encoding"]))) {
        return reply.send(body);
      }
      return reply
        .header("Content-Encoding", "gzip")
        .send(await promisify(gzip)(body));
    },
  );

  return server;
}
