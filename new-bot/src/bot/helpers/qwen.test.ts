import assert from "node:assert/strict";
import { test, type mock } from "node:test";
import axios, { AxiosError, type AxiosResponse } from "axios";
import {
  MAX_DIALOG_TOKENS,
  QwenDialogs,
  digestWithQwen,
  findForeignWords,
  wantsOtherLanguage,
  type QwenMessage,
  type QwenPhoto,
  type QwenTool,
} from "./qwen.js";

type Body = {
  messages: QwenMessage[];
  tools?: QwenTool[];
  tool_choice?: string;
};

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
    mayUseTools: true,
    buildTurn: async (afterId: number) => {
      after.push(afterId);
      return {
        text: `<target_message>${question}</target_message>`,
        photos: [] as QwenPhoto[],
      };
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

test("the bot does not touch its memory when nobody asked it to speak", async (t) => {
  const memoryTool = {
    type: "function" as const,
    function: { name: "chat_memory", description: "", parameters: {} },
  };
  mockServer(t, ({ tool_choice: choice }) => {
    if (choice === "none") {
      return reply("просто слова");
    }
    const { data } = reply("");
    const call = {
      function: {
        name: "chat_memory",
        arguments: '{"action":"Забыть","number":"№7","reply":"ок"}',
      },
    };
    const [{ message }] = data.choices;
    Object.assign(message, { tool_calls: [call] });
    return { data };
  });
  const dialogs = new QwenDialogs({ ...options, memoryTool });
  const own = await dialogs.ask({ ...request(1, "ну"), mayUseTools: false });
  assert.equal(own.memory, undefined);
  assert.equal(own.text, "просто слова");
  const { memory } = await dialogs.ask(request(2, "гуф забудь 7"));
  assert.deepEqual(memory, {
    action: "забыть",
    number: 7,
    text: "",
    reply: "ок",
  });
});

test("a promise to remember is checked before it reaches the chat", async (t) => {
  const memoryTool = {
    type: "function" as const,
    function: { name: "chat_memory", description: "", parameters: {} },
  };
  const noting = (saved: string) => {
    const { data } = reply("");
    const call = {
      function: {
        name: "chat_memory",
        arguments: `{"action":"запомнить","text":"${saved}","reply":"Есть."}`,
      },
    };
    Object.assign(data.choices[0].message, { tool_calls: [call] });
    return { data };
  };
  // Что модель ответит сначала и что после напоминания
  let answers: unknown[] = [];
  const { bodies } = mockServer(t, () => answers.shift());
  const dialogs = new QwenDialogs({ ...options, memoryTool });
  const ask = (id: number, ...said: unknown[]) => {
    answers = said;
    bodies.length = 0;
    return dialogs.ask(request(id, "гуф, запиши: сбор в девять", id));
  };
  // Просили и пообещала: спрашиваем, просят ли, и даём записать
  const yes = reply("Да.");
  const saved = await ask(2, reply("Записал, буду."), yes, noting("в девять"));
  assert.equal(saved.memory?.text, "в девять");
  assert.match(
    String(bodies[2].messages.at(-1)?.content),
    /Вызови chat_memory/,
  );
  saved.remember("Есть.", { result: "Записано." });

  // Лишние вопросы и неверное «записал» в разговоре не остаются
  await ask(2, reply("Ага."));
  const seen = JSON.stringify(bodies[0].messages);
  assert.doesNotMatch(seen, /Записал, буду|да или нет|Вызови/);

  // Не просили: первый ответ остаётся
  const plain = await ask(3, reply("Забыл, и ладно."), reply("нет"));
  assert.equal(plain.memory, undefined);
  assert.equal(plain.text, "Забыл, и ладно.");

  // Просили, но записать так и не вышло: «записал» в чат не уходит
  const unsaved = await ask(4, reply("Записал."), yes, reply("Записал."));
  assert.equal(unsaved.memory?.action, "");
  const broken = await ask(5, reply("Записал."), yes, failure(500));
  assert.equal(broken.memory?.action, "");

  // Обычный разговор лишних запросов не стоит, а своей воли у бота нет
  await ask(6, reply("Перезаписал кассету, а ты?"), reply("лишнее"));
  assert.equal(answers.length, 1);
  answers = [reply("Записал."), reply("лишнее")];
  await dialogs.ask({ ...request(7, "ну", 7), mayUseTools: false });
  assert.equal(answers.length, 1);
});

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
  assert.match(String(messages[1].content), /вопрос3/);
});

test("the latest exchange stays even when it is oversized", async (t) => {
  mockServer(t, () => reply("Да.", MAX_DIALOG_TOKENS + 1));
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(1, "раз"), "Да.");
  const next = request(2, "два");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [1]);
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

test("foreign words cause one request to say the same in Russian", async (t) => {
  const { bodies } = mockServer(t, (_body, call) =>
    reply(call === 1 ? "Отличный taste 除了." : "Вкус отличный."),
  );
  const answer = await new QwenDialogs(options).ask(request(1, "как еда?"));
  assert.equal(answer.text, "Вкус отличный.");
  assert.equal(answer.retried, true);
  assert.deepEqual(answer.foreignWords, ["taste", "除了"]);
  assert.equal(bodies.length, 2);
  const added = bodies[1].messages.slice(bodies[0].messages.length);
  assert.deepEqual(
    bodies[1].messages.slice(0, bodies[0].messages.length),
    bodies[0].messages,
  );
  assert.deepEqual(added[0], {
    role: "assistant",
    content: "Отличный taste 除了.",
  });
  assert.match(
    added[1].content as string,
    /по-русски, без слов: taste, 除了\./,
  );
});

test("the first answer survives a failed, empty or equally bad retry", async (t) => {
  for (const bad of [failure(500), reply(""), reply("Мерзкий smell.")]) {
    const { post } = mockServer(t, (_body, call) =>
      call === 1 ? reply("Отличный taste.") : bad,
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

test("an answer in flight does not bring a forgotten dialog back", async (t) => {
  mockServer(t, () => reply("Да."));
  const dialogs = new QwenDialogs(options);
  await askAndSend(dialogs, request(100, "старое"), "Да.");
  // Обработчики работают одновременно: поздний вопрос мог начаться до просьбы забыть
  for (const [asked, cleared] of [
    [105, 106],
    [111, 110],
  ]) {
    const { remember } = await dialogs.ask(request(asked, "в пути"));
    dialogs.forget(1, cleared);
    remember("Да.");
    const next = request(120, "новое");
    await dialogs.ask(next);
    assert.deepEqual(next.after, [cleared]);
  }
  // После просьбы диалог снова копится
  await askAndSend(dialogs, request(130, "ещё"), "Да.");
  const next = request(140, "и ещё");
  await dialogs.ask(next);
  assert.deepEqual(next.after, [130]);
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

const drawingTool: QwenTool = {
  type: "function",
  function: { name: "draw_picture", description: "", parameters: {} },
};

function toolCall(argument: string, name = "draw_picture") {
  return {
    data: {
      choices: [
        {
          message: {
            content: "",
            tool_calls: [{ function: { name, arguments: argument } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
  };
}

test("a drawing request is returned and stays in the dialog as a tool call", async (t) => {
  const { bodies } = mockServer(t, (_body, call) =>
    call === 1
      ? toolCall(
          '{"description":" рыжая\\n лиса ","format":"portrait","caption":"Лови"}',
        )
      : reply("Ага."),
  );
  const dialogs = new QwenDialogs({ ...options, drawingTool });
  const answer = await dialogs.ask(request(1, "нарисуй лису"));
  assert.deepEqual(answer.drawing, {
    description: "рыжая лиса",
    format: "portrait",
    caption: "Лови",
    editPhoto: false,
  });
  answer.remember("Лови", { result: "нарисовано", picture: "data:fox" });
  const next = await dialogs.ask(request(2, "спасибо"));
  assert.equal(next.lastPicture, "data:fox");
  assert.doesNotMatch(JSON.stringify(bodies[1]), /data:fox/);
  assert.deepEqual(bodies[1].tools, bodies[0].tools);
  const [call, result, caption] = bodies[1].messages.slice(2);
  assert.equal(call.tool_calls?.[0].function.name, "draw_picture");
  assert.match(
    call.tool_calls?.[0].function.arguments ?? "",
    /"format":"portrait"/,
  );
  assert.deepEqual(
    [result.role, result.tool_call_id, result.content],
    ["tool", call.tool_calls?.[0].id, "нарисовано"],
  );
  assert.deepEqual(caption, { role: "assistant", content: "Лови" });
});

test("an unknown picture format becomes a square", async (t) => {
  for (const [format, expected] of [
    [',"format":1', "square"],
    ["", "square"],
    [',"format":null', "square"],
    [',"format":"круглая"', "square"],
    [',"format":" Landscape"', "landscape"],
  ]) {
    const { post } = mockServer(t, () =>
      toolCall(`{"description":"лиса","caption":"а"${format}}`),
    );
    const dialogs = new QwenDialogs({ ...options, drawingTool });
    // eslint-disable-next-line no-await-in-loop
    const answer = await dialogs.ask(request(1, "нарисуй лису"));
    assert.equal(answer.drawing?.format, expected);
    post.mock.restore();
  }
});

test("a broken or unwanted drawing request becomes a plain answer", async (t) => {
  const good = '{"description":"лиса","caption":"а"}';
  const cases = [
    { call: toolCall("{broken"), mayUseTools: true },
    { call: toolCall('{"caption":"без описания"}'), mayUseTools: true },
    { call: toolCall(good, "other_tool"), mayUseTools: true },
    { call: toolCall(good), mayUseTools: false },
    { call: reply('<tool_call>{"name":"draw_picture"'), mayUseTools: true },
  ];
  for (const { call, mayUseTools } of cases) {
    const { bodies, post } = mockServer(t, (body) =>
      body.tool_choice === "none" ? reply("Просто ответ.") : call,
    );
    const dialogs = new QwenDialogs({ ...options, drawingTool });
    // eslint-disable-next-line no-await-in-loop
    const answer = await dialogs.ask({ ...request(1, "ну"), mayUseTools });
    assert.equal(answer.drawing, undefined);
    assert.equal(answer.text, "Просто ответ.");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].tool_choice, "none");
    post.mock.restore();
  }
});

test("photos go before the text and are not checked for foreign words", async (t) => {
  const { bodies } = mockServer(t, () => reply("Вывеска sale."));
  const dialogs = new QwenDialogs(options);
  const seen: (string | undefined)[] = [];
  const withPhoto = (id: number, photos: QwenPhoto[]) => ({
    ...request(id, "что тут?"),
    buildTurn: async (_afterId: number, latestPhotoId?: string) => {
      seen.push(latestPhotoId);
      return { text: "вопрос", photos };
    },
  });
  const answer = await dialogs.ask(
    withPhoto(1, [
      { id: "a", dataUrl: "data:a" },
      { id: "b", dataUrl: "data:b" },
    ]),
  );
  answer.remember("Вывеска sale.");
  await dialogs.ask(withPhoto(2, []));
  assert.equal(answer.photos, 2);
  assert.deepEqual(bodies[0].messages[1].content, [
    { type: "image_url", image_url: { url: "data:a" } },
    { type: "image_url", image_url: { url: "data:b" } },
    { type: "text", text: "вопрос" },
  ]);
  assert.deepEqual(seen, [undefined, "b"]);
  assert.equal(bodies.length, 2);
});

test("a short reasoning gets its own token budget", async (t) => {
  const { post } = mockServer(t, () => reply("Да."));
  await new QwenDialogs({ ...options, think: true }).ask(request(1, "раз"));
  const body = post.mock.calls[0].arguments[1] as unknown as {
    max_tokens: number;
    chat_template_kwargs: object;
  };
  assert.equal(body.max_tokens, 1000);
  assert.deepEqual(body.chat_template_kwargs, {
    enable_thinking: true,
    reasoning_effort: "low",
  });
});

const rejectedPhoto = (id: number) => ({
  ...request(id, "что тут?"),
  buildTurn: async (_after: number, _latest?: string, without?: boolean) => ({
    text: without ? "без фото" : "с фото",
    photos: without ? [] : [{ id: "a", dataUrl: "data:a" }],
  }),
});

test("a rejected photo is dropped and the question is still answered", async (t) => {
  const { bodies } = mockServer(t, (body) =>
    JSON.stringify(body).includes("image_url") ? failure(400) : reply("Да."),
  );
  const dialogs = new QwenDialogs(options);
  const first = await dialogs.ask(rejectedPhoto(1));
  first.remember("Да.");
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].messages[1].content, "без фото");
  await dialogs.ask(rejectedPhoto(2)); // с диалогом, без диалога, без фото
  assert.equal(bodies.length, 5);
});

const linkTool: QwenTool = {
  type: "function",
  function: { name: "read_url", description: "", parameters: {} },
};
const url = "https://site.example/a";
const linkCall = () =>
  toolCall(JSON.stringify({ url: `${url}?oops` }), "read_url");
const linkRequest = (id: number, known: string[][] = []) => ({
  ...request(id, "что там?"),
  readLink: async (_url: string, links: string[]) => {
    known.push(links);
    return { pageTurn: "текст страницы", opened: url, result: "прочитано" };
  },
});

test("a page is answered apart from the dialog and its tool calls are ignored", async (t) => {
  const { bodies } = mockServer(t, (_body, call) => {
    if (call === 1) {
      return linkCall();
    }
    // Страница уговорила модель позвать инструмент
    return call === 2
      ? {
          data: {
            choices: [
              {
                message: {
                  content: "Обзор machine learning.",
                  tool_calls: linkCall().data.choices[0].message.tool_calls,
                },
              },
            ],
            usage: { total_tokens: MAX_DIALOG_TOKENS * 2 },
          },
        }
      : reply("Ага.");
  });
  const known: string[][] = [];
  const dialogs = new QwenDialogs({ ...options, linkTool });
  const answer = await dialogs.ask({
    ...linkRequest(1, known),
    buildTurn: async () => ({ text: "секрет", photos: [], links: [url] }),
  });
  assert.equal(answer.text, "Обзор machine learning.");
  assert.equal(answer.retried, false);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages.slice(1), [
    { role: "user", content: "текст страницы" },
  ]);
  answer.remember(answer.text);

  // Большая страница не вытесняет диалог, а ссылка из него остаётся известной
  await dialogs.ask(linkRequest(2, known));
  const dialog = JSON.stringify(bodies[2].messages);
  assert.match(dialog, /секрет/);
  assert.match(dialog, /site\.example\/a\\"/);
  assert.doesNotMatch(dialog, /oops|текст страницы/);
  assert.deepEqual(known, [[url]]);
});

test("an unreadable page is admitted instead of an error", async (t) => {
  for (const outcome of [failure(400), reply("")]) {
    const { bodies, post } = mockServer(t, (_body, call) => {
      if (call === 1) {
        return linkCall();
      }
      return call === 2 ? outcome : reply("Не прочиталось.");
    });
    const dialogs = new QwenDialogs({ ...options, linkTool });
    // eslint-disable-next-line no-await-in-loop
    const answer = await dialogs.ask(linkRequest(1));
    assert.equal(answer.text, "Не прочиталось.");
    assert.equal(bodies.length, 3);
    assert.equal(bodies[1].tool_choice, "none");
    assert.equal(bodies[2].messages.at(-1)?.role, "tool");
    post.mock.restore();
  }
});

// Вызов инструмента не влез в предел, и сервер его выбросил
const cutOff = {
  data: { choices: [{ message: { content: null }, finish_reason: "length" }] },
};

test("words before a dropped tool call are not taken for an answer", async (t) => {
  const { bodies } = mockServer(t, (_body, call) => {
    if (call === 1) {
      return reply("Отличный taste.");
    }
    return call === 2
      ? {
          data: {
            choices: [
              {
                message: {
                  content: "Сейчас.",
                  tool_calls: toolCall("{}").data.choices[0].message.tool_calls,
                },
              },
            ],
          },
        }
      : reply('Вкус отличный. <tool_call>{"name":"draw_picture"');
  });
  const dialogs = new QwenDialogs({ ...options, drawingTool });
  const answer = await dialogs.ask(request(1, "как еда?"));
  assert.equal(bodies[2].tool_choice, "none");
  assert.equal(answer.text, "Вкус отличный.");
});

test("whether an answer is expected is read from one word or a tool call", async (t) => {
  const cases: [unknown, boolean][] = [
    [reply("ответить"), true],
    [reply("**Ответить.**"), true],
    [reply("молчать"), false],
    [reply("Молчать, это не вопрос, чтобы ответить"), false],
    [reply(""), false],
    [toolCall('{"description":"лиса","caption":"а"}'), true],
    [cutOff, true],
    [failure(400), true],
  ];
  for (const [answer, expected] of cases) {
    const { bodies, post } = mockServer(t, () => answer);
    const dialogs = new QwenDialogs({ ...options, drawingTool });
    assert.equal(
      // eslint-disable-next-line no-await-in-loop
      await dialogs.isAnswerExpected(request(1, "ну"), "ответить или молчать"),
      expected,
    );
    // Инструменты в запросе те же, что в самом ответе: начало запроса не меняется
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].tools, [drawingTool]);
    assert.equal(bodies[0].tool_choice, "auto");
    post.mock.restore();
  }
});

test("only a clear yes confirms what the model is about to do", async (t) => {
  const called = toolCall('{"description":"лиса","caption":"а"}');
  const cases: [unknown[], boolean][] = [
    [[reply("Да.")], true],
    [[reply("**да**")], true],
    [[reply("нет")], false],
    [[reply("Давно пора")], false],
    [[reply("Да нет, это оборот")], false],
    [[reply("")], false],
    [[called, reply("да")], true],
    [[called, reply("нет")], false],
  ];
  for (const [answers, expected] of cases) {
    const left = [...answers];
    const { bodies, post } = mockServer(t, () => left.shift());
    const dialogs = new QwenDialogs({ ...options, drawingTool });
    assert.equal(
      // eslint-disable-next-line no-await-in-loop
      await dialogs.isConfirmed(request(1, "забудь"), "да или нет"),
      expected,
    );
    assert.deepEqual(
      bodies.map((body) => body.tool_choice),
      ["auto", "none"].slice(0, answers.length),
    );
    post.mock.restore();
  }
});

test("every request names its own presence penalty and no grammar", async (t) => {
  const { bodies } = mockServer(t, () => reply("Да."));
  await new QwenDialogs(options).ask(request(1, "раз"));
  await digestWithQwen(options, "задание", "чат", new AbortController().signal);
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal((body as { presence_penalty?: number }).presence_penalty, 0);
    assert.ok(!("grammar" in body));
  }
});

const longOpening: QwenMessage[] = [
  ...opening,
  { role: "user", content: "пример" },
  { role: "assistant", content: "ответ" },
];

function cached(content: string, cacheN: number, promptN: number) {
  const { data } = reply(content);
  return {
    data: { ...data, timings: { cache_n: cacheN, prompt_n: promptN } },
  };
}

const isWarmUp = (body: Body) => body.messages.length === 2;
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

test("a cold opening is sent once more on its own, after the answer", async (t) => {
  let isCold = true;
  const { bodies } = mockServer(t, (body) => {
    if (isWarmUp(body)) {
      isCold = false;
      return cached("П", 900, 1000);
    }
    return isCold ? cached("Ага.", 0, 2000) : cached("Ага.", 1890, 30);
  });
  let now = 0;
  const dialogs = new QwenDialogs(
    { ...options, opening: longOpening, drawingTool },
    () => now,
  );

  await dialogs.ask(request(1, "раз", 1));
  await settle();
  assert.deepEqual(bodies.map(isWarmUp), [false, true]);
  const [answer, warmUp] = bodies as (Body & { max_tokens: number })[];
  // Начало запроса то же до последнего примера, иначе кеш не пригодится
  assert.deepEqual(warmUp, {
    ...answer,
    messages: longOpening.slice(0, 2),
    max_tokens: 1,
  });

  // Начало уже в кеше: больше не нужно
  now += 60 * 60 * 1000;
  await dialogs.ask(request(1, "два", 2));
  await settle();
  assert.equal(bodies.length, 3);

  // Модель перезапустили
  isCold = true;
  await dialogs.ask(request(1, "три", 3));
  await settle();
  assert.deepEqual(bodies.slice(3).map(isWarmUp), [false, true]);
});

test("a partly cached opening is cold, and a failed warm-up is tried again", async (t) => {
  let cacheN = 0;
  let isDown = false;
  const { bodies } = mockServer(t, (body) => {
    if (!isWarmUp(body)) {
      return cached("Ага.", cacheN, 100);
    }
    return isDown ? failure(502) : cached("П", 0, 1900);
  });
  const warmUps = () => bodies.filter(isWarmUp).length;
  let now = 0;
  const dialogs = new QwenDialogs(
    { ...options, opening: longOpening },
    () => now,
  );
  const askLater = async (chatId: number) => {
    now += 11 * 60 * 1000;
    await dialogs.ask(request(1, "раз", chatId));
    await settle();
  };
  await askLater(1);
  assert.equal(warmUps(), 1);

  // В кеше только описание инструментов
  cacheN = 942;
  isDown = true;
  await askLater(2);
  assert.equal(warmUps(), 2);

  cacheN = 1890;
  isDown = false;
  await askLater(3);
  assert.equal(warmUps(), 3);
  await askLater(4);
  assert.equal(warmUps(), 3);
});

test("a request without tools says nothing about the opening", async (t) => {
  // Пустой ответ бот переспрашивает уже без инструментов, там начало другое
  const { bodies } = mockServer(t, (body) => {
    if (isWarmUp(body)) {
      return cached("П", 0, 1900);
    }
    return body.tool_choice === "none"
      ? cached("Ага.", 0, 1500)
      : cached("", 1890, 30);
  });
  let now = 0;
  const dialogs = new QwenDialogs(
    { ...options, opening: longOpening, drawingTool },
    () => now,
  );
  await dialogs.ask(request(1, "раз", 1));
  await settle();
  now += 60 * 60 * 1000;
  await dialogs.ask(request(1, "два", 2));
  await settle();
  assert.deepEqual(
    bodies.map((body) => (isWarmUp(body) ? "warm-up" : body.tool_choice)),
    ["auto", "none", "warm-up", "auto", "none"],
  );
});

test("a failed warm-up does not spoil answers or repeat at once", async (t) => {
  const { bodies } = mockServer(t, (body) =>
    isWarmUp(body) ? failure(502) : cached("Ага.", 0, 2000),
  );
  let now = 0;
  const dialogs = new QwenDialogs(
    { ...options, opening: longOpening },
    () => now,
  );
  const first = await dialogs.ask(request(1, "раз", 1));
  assert.equal(first.text, "Ага.");
  await settle();
  now += 60 * 1000;
  await dialogs.ask(request(1, "два", 2));
  await settle();
  assert.equal(bodies.filter(isWarmUp).length, 1);
  now += 10 * 60 * 1000;
  await dialogs.ask(request(1, "три", 3));
  await settle();
  assert.equal(bodies.filter(isWarmUp).length, 2);
});

test("the warm-up does not get ahead of an answer that is about to follow", async (t) => {
  let decision = "ответить";
  const { bodies } = mockServer(t, (body) =>
    cached(isWarmUp(body) ? "П" : decision, 0, 2000),
  );
  const expected = new QwenDialogs({ ...options, opening: longOpening });
  assert.equal(await expected.isAnswerExpected(request(1, "раз"), "?"), true);
  await settle();
  assert.equal(bodies.filter(isWarmUp).length, 0);

  decision = "молчать";
  const silent = new QwenDialogs({ ...options, opening: longOpening });
  assert.equal(await silent.isAnswerExpected(request(1, "раз"), "?"), false);
  await settle();
  assert.equal(bodies.filter(isWarmUp).length, 1);
});
