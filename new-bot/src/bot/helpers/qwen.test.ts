import assert from "node:assert/strict";
import { test, type mock } from "node:test";
import axios, { AxiosError, type AxiosResponse } from "axios";
import {
  MAX_DIALOG_TOKENS,
  QwenDialogs,
  findForeignWords,
  wantsOtherLanguage,
  type QwenMessage,
} from "./qwen.js";

type Body = { messages: QwenMessage[]; grammar?: string };

const opening: QwenMessage[] = [{ role: "system", content: "характер" }];
const options = {
  url: "http://llm.test/",
  key: "secret",
  opening,
  trim: (answer: string) => answer.trim().slice(0, 40),
};

function reply(content: string, totalTokens = 100) {
  return {
    data: {
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { total_tokens: totalTokens },
      timings: { cache_n: 7, prompt_n: 3, predicted_n: 5 },
    },
  };
}

function failure(status: number) {
  return new AxiosError("failed", "ERR", undefined, undefined, {
    status,
  } as AxiosResponse);
}

function mockServer(
  t: { mock: typeof mock },
  answer: (body: Body, call: number) => unknown,
) {
  const bodies: Body[] = [];
  const post = t.mock.method(
    axios,
    "post",
    async (_url: string, body: Body) => {
      bodies.push(structuredClone(body));
      const result = answer(body, bodies.length);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
  );
  return { bodies, post };
}

function request(messageId: number, question: string, chatId = 1) {
  const after: number[] = [];
  return {
    after,
    chatId,
    messageId,
    question,
    buildTurn: async (afterId: number) => {
      after.push(afterId);
      return `<target_message>${question}</target_message>`;
    },
  };
}

async function askAndSend(
  dialogs: QwenDialogs,
  question: ReturnType<typeof request>,
  sentText: string,
) {
  const answer = await dialogs.ask(question);
  answer.remember(sentText);
}

test("the dialog only grows at the end, so the model can reuse its cache", async (t) => {
  const { bodies, post } = mockServer(t, () => reply("Привет."));
  const dialogs = new QwenDialogs(options);

  const first = request(10, "раз");
  await askAndSend(dialogs, first, "Привет.");
  const second = request(20, "два");
  await askAndSend(dialogs, second, "Привет.");

  assert.deepEqual(first.after, [0]);
  assert.deepEqual(second.after, [10]);
  assert.deepEqual(bodies[1].messages.slice(0, 2), bodies[0].messages);
  assert.deepEqual(
    bodies[1].messages.map(({ role }) => role),
    ["system", "user", "assistant", "user"],
  );
  const [url, , requestConfig] = post.mock.calls[0].arguments as unknown as [
    string,
    Body,
    { headers: { Authorization: string }; maxRedirects: number },
  ];
  assert.equal(url, "http://llm.test/v1/chat/completions");
  assert.equal(requestConfig.headers.Authorization, "Bearer secret");
  assert.equal(requestConfig.maxRedirects, 0);
});

test("chats do not see each other", async (t) => {
  const { bodies } = mockServer(t, () => reply("Ага."));
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(10, "тайна", 1), "Ага.");
  await dialogs.ask(request(10, "вопрос", 2));
  assert.equal(JSON.stringify(bodies[1]).includes("тайна"), false);
});

test("an unsent or failed answer leaves the dialog unchanged", async (t) => {
  const { bodies } = mockServer(t, (_body, call) =>
    call === 2 ? failure(502) : reply("Ну."),
  );
  const dialogs = new QwenDialogs(options);
  await dialogs.ask(request(10, "не отправлен"));
  await assert.rejects(dialogs.ask(request(20, "сбой")));
  const third = request(30, "третий");
  await dialogs.ask(third);
  assert.deepEqual(third.after, [0]);
  assert.equal(bodies[2].messages.length, 2);
});

test("a long dialog loses its older half once and stays valid", async (t) => {
  let tokens = 100;
  const { bodies } = mockServer(t, () => reply("Да.", tokens));
  const dialogs = new QwenDialogs(options);
  for (const id of [1, 2, 3, 4]) {
    tokens = id === 4 ? MAX_DIALOG_TOKENS + 1 : 100;
    // eslint-disable-next-line no-await-in-loop
    await askAndSend(dialogs, request(id, `вопрос${id}`), "Да.");
  }
  const next = request(5, "вопрос5");
  await dialogs.ask(next);
  const { messages } = bodies[4];
  assert.deepEqual(next.after, [4]);
  assert.deepEqual(
    messages.map(({ role }) => role),
    ["system", "user", "assistant", "user", "assistant", "user"],
  );
  assert.match(messages[1].content, /вопрос3/);
});

test("one oversized exchange is forgotten completely", async (t) => {
  mockServer(t, () => reply("Да.", MAX_DIALOG_TOKENS + 1));
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(1, "раз"), "Да.");
  const next = request(2, "два");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [0]);
});

test("a dialog the server rejects is started again once", async (t) => {
  const { bodies } = mockServer(t, (_body, call) =>
    call === 2 ? failure(400) : reply("Да."),
  );
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(1, "раз"), "Да.");
  const next = request(2, "два");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [1, 0]);
  assert.equal(bodies.length, 3);
  assert.equal(bodies[2].messages.length, 2);
});

test("a rejected first question fails without a loop", async (t) => {
  const { bodies } = mockServer(t, () => failure(400));
  await assert.rejects(new QwenDialogs(options).ask(request(1, "раз")));
  assert.equal(bodies.length, 1);
});

test("an idle dialog starts again from recent messages", async (t) => {
  mockServer(t, () => reply("Да."));
  let now = 0;
  const dialogs = new QwenDialogs(options, () => now);
  await askAndSend(dialogs, request(1, "раз"), "Да.");
  now = 7 * 60 * 60 * 1000;
  const next = request(2, "два");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [0]);
});

test("foreign words cause one retry with Russian letters only", async (t) => {
  const { bodies } = mockServer(t, ({ grammar }) =>
    reply(grammar ? "Вкус отличный." : "Отличный taste 除了."),
  );
  const answer = await new QwenDialogs(options).ask(request(1, "как еда?"));
  assert.equal(answer.text, "Вкус отличный.");
  assert.equal(answer.retried, true);
  assert.deepEqual(answer.foreignWords, ["taste", "除了"]);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages, bodies[0].messages);
});

test("the first answer survives a failed or empty retry", async (t) => {
  for (const bad of [failure(500), reply("")]) {
    const { post } = mockServer(t, ({ grammar }) =>
      grammar ? bad : reply("Отличный taste."),
    );
    // eslint-disable-next-line no-await-in-loop
    const answer = await new QwenDialogs(options).ask(request(1, "как еда?"));
    assert.equal(answer.text, "Отличный taste.");
    assert.equal(answer.retried, false);
    post.mock.restore();
  }
});

test("another language is allowed when the person asks for it", async (t) => {
  const { bodies } = mockServer(t, () => reply("The cat sleeps."));
  await new QwenDialogs(options).ask(
    request(1, "Гуф, переведи на английский: кот спит"),
  );
  assert.equal(bodies.length, 1);
});

test("a foreign word in the part that is cut off does not cost a retry", async (t) => {
  const { bodies } = mockServer(t, () => reply(`${"да ".repeat(20)}taste`));
  await new QwenDialogs(options).ask(request(1, "как еда?"));
  assert.equal(bodies.length, 1);
});

test("the question right after a translation may stay in that language", async (t) => {
  const { bodies } = mockServer(t, () => reply("the cat sleeps"));
  const dialogs = new QwenDialogs(options);
  await askAndSend(
    dialogs,
    request(1, "переведи на английский: кот спит"),
    "the cat sleeps",
  );
  await askAndSend(
    dialogs,
    request(2, "а теперь про собаку"),
    "the dog sleeps",
  );
  assert.equal(bodies.length, 2);
  await dialogs.ask(request(3, "как дела?"));
  assert.equal(bodies.length, 4);
});

test("questions queued out of order do not move the dialog back", async (t) => {
  mockServer(t, () => reply("Да."));
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(105, "поздний"), "Да.");
  await askAndSend(dialogs, request(100, "ранний"), "Да.");
  const next = request(110, "следующий");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [105]);
});

test("findForeignWords", () => {
  const cases: [string, string, string[]][] = [
    ["Обычный ответ, 100% ёж!", "", []],
    ["нибудьnice и vision", "", ["нибудьnice", "vision"]],
    ["Купи Windows, там wifi", "", []],
    ["Запусти `git log`, см. https://example.com/abc", "", []],
    ["Это deciding момент", "@vasya: deciding", []],
    [
      "Твой message дошёл",
      "<target_message>\nТекст: ну\n</target_message>",
      ["message"],
    ],
    ["Спроси @some_user", "", []],
    ["Учи Python, бери RTX 4070, в XXI веке без VPN никак", "", []],
    ["Скачай mp3 на 5 mb", "", []],
    ["Гарна ідея, треба її обміркувати", "", []],
    ["Such secret", "", ["secret"]],
    ["котBORISа", "", ["котBORISа"]],
  ];
  for (const [answer, chat, expected] of cases) {
    assert.deepEqual(findForeignWords(answer, chat), expected, answer);
  }
});

test("wantsOtherLanguage", () => {
  for (const question of [
    "гуф скажи это по-английски",
    "Гуфовский, переведи: привет",
    "гуф как будет по-японски кот",
    "Гуф, what is love?",
  ]) {
    assert.equal(wantsOtherLanguage(question), true, question);
  }
  for (const question of [
    "гуф как дела",
    "Гуфи?",
    "гуф скажи по-русски",
    "гуф https://example.com/translate что тут",
    "гуф 100?",
  ]) {
    assert.equal(wantsOtherLanguage(question), false, question);
  }
});
