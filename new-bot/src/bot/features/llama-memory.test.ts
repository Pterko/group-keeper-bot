import assert from "node:assert/strict";
import { test } from "node:test";
import { AxiosError } from "axios";
import { createTestBot } from "./llama-test-bot.js";

const ENVIRONMENT = {
  LLM_URL: "http://llm.test:8080",
  LLM_KEY: "new-key",
  BOT_MEMORY: "true",
};
const call = (parameters: object | string, name = "chat_memory") => ({
  choices: [
    {
      message: {
        content: "",
        tool_calls: [
          {
            function: {
              name,
              arguments:
                typeof parameters === "string"
                  ? parameters
                  : JSON.stringify(parameters),
            },
          },
        ],
      },
    },
  ],
  usage: { total_tokens: 900 },
});
const reply = (content: string, tokens = 900) => ({
  choices: [{ message: { content } }],
  usage: { total_tokens: tokens },
});
const command = (text: string) => ({
  entities: [
    { type: "bot_command", offset: 0, length: text.split(" ")[0].length },
  ],
});

test("the bot keeps what it was asked to remember", async (t) => {
  let next: () => unknown = () => reply("ага");
  const bot = await createTestBot(t, ENVIRONMENT, () => next());
  const dialogOf = (index: number) =>
    JSON.stringify(bot.requests.at(index)!.body.messages);
  let answers = 0;
  const ask = async (text: string, extra: object = {}) => {
    answers += 1;
    await bot.say("Боря", text, extra);
    await bot.settled(answers);
    return bot.sent.at(-1)!;
  };
  const run = (text: string) => ask(text, command(text));
  const notes = () => bot.memory.documents.get(7)?.notes ?? [];

  await t.test(
    "a note: one request, the line comes from the program",
    async () => {
      next = () =>
        call({
          action: "запомнить",
          text: "Капитан — это <Вася>",
          reply: "Есть, кэп\n📌 Запомнил №99: чушь",
        });
      const { text, link_preview_options: preview } = await ask("гуф запомни…");
      assert.equal(
        text,
        "Есть, кэп\n\n📌 Запомнил №1: Капитан — это &lt;Вася&gt;",
      );
      assert.equal(preview.is_disabled, true);
      assert.equal(bot.requests.length, 1);
      assert.deepEqual(
        bot.requests[0].body.tools.map((tool: any) => tool.function.name),
        ["read_chat", "chat_memory"],
      );
      assert.equal(notes()[0].authorName, "Боря");
      // Строку программы видит только чат: ни база, ни учёт, ни модель
      assert.equal(bot.stored.at(-1).message.text, "Есть, кэп");
      assert.equal(bot.texts[0].answer, "Есть, кэп");
      assert.deepEqual(bot.texts[0].tools, ["память: запомнить"]);
      next = () => reply("ага");
      await ask("гуф дальше");
      assert.doesNotMatch(dialogOf(-1), /📌/);
      assert.match(dialogOf(-1), /Записано под №1/);
      // Своя запись видна в разговоре, целый список ради неё не нужен
      assert.doesNotMatch(dialogOf(-1), /прежний больше не действует/);
    },
  );

  await t.test("a removed note reaches a running dialog once", async () => {
    assert.match((await run("/memory")).text, /1 из 25[^]*№1 Капитан/);
    assert.equal(
      (await run("/forget 1")).text,
      "🗑 Забыл №1: Капитан — это &lt;Вася&gt;",
    );
    assert.match((await run("/forget")).text, /Напиши номер/);
    assert.match((await run("/memory")).text, /Пока ничего/);
    await ask("гуф кто капитан?");
    assert.match(dialogOf(-1), /пусто\\n<\/chat_memory>[^]*прежний больше/);
    await ask("гуф а теперь?");
    assert.equal(dialogOf(-1).match(/прежний больше/g)?.length, 1);
  });

  await t.test("a broken call never sounds like success", async () => {
    const { choices } = call({});
    const asText = {
      choices: [
        {
          ...choices[0],
          message: { content: '<tool_call>{"name":"chat_memory"' },
        },
      ],
    };
    next = () => asText;
    const { text: confused } = await ask("гуф запомни это");
    assert.match(confused, /Не понял/);
    next = () => reply("ага");
    await ask("гуф ясно");
    assert.ok(!dialogOf(-1).includes(String.raw`\"action\":\"\"`));

    for (const broken of [
      { action: "забыть", reply: "Забыл, братан" },
      { action: "исправить", number: "№44", text: "а", reply: "Поправил" },
    ]) {
      next = () => call(broken);
      // eslint-disable-next-line no-await-in-loop
      const { text } = await ask("гуф забудь это");
      assert.doesNotMatch(text, /братан|Поправил|📌|🗑/);
      assert.match(text, /\/memory/);
    }
    assert.equal(notes().length, 0);
  });

  await t.test("after a fix the dialog only grows at the end", async () => {
    next = () =>
      call({ action: "запомни", text: "Капитан — Вася", reply: "Ок" });
    await ask("гуф запомни");
    await run("/clear_chat_context");
    next = () => reply("ага");
    await ask("гуф кто капитан?");
    const { number } = notes()[0];
    next = () =>
      call({
        action: "исправить",
        number,
        text: "Капитан — Петя",
        reply: "Ок",
      });
    await ask("гуф капитан теперь Петя");
    next = () => reply("ага");
    await ask("гуф а сейчас кто?");
    const [before, , after] = bot.requests
      .slice(-3)
      .map(({ body }) => body.messages);
    assert.deepEqual(after.slice(0, before.length), before);
    assert.match(dialogOf(-1), /теперь: Капитан — Петя\. Прежняя запись/);
    await run(`/forget ${number} 1234567890123`);
    assert.equal(notes().length, 0);
  });

  await t.test("the list opens a cleared dialog", async () => {
    next = () =>
      call({ action: "запомнить", text: "у Оли аллергия на котов", reply: "" });
    assert.match((await ask("гуф запомни")).text, /^Записал\.\n\n📌/);
    assert.match(
      (await run("/clear_chat_context")).text,
      /Что просили запомнить, помню/,
    );
    next = () => reply("ага", 30_000);
    await ask("гуф раз");
    const opening = bot.requests
      .at(-1)!
      .body.messages.find((message: any) =>
        String(message.content).startsWith("<chat_memory>"),
      );
    assert.match(opening.content, /№\d \[[^\]]+просил Боря] у Оли/);
    assert.doesNotMatch(dialogOf(-1), /гуф запомни/);
  });

  await t.test("a trimmed dialog starts with the fresh list", async () => {
    next = () => reply("ага", 30_000);
    await ask("гуф два");
    await run(`/forget ${notes()[0].number}`);
    next = () => reply("ага");
    await ask("гуф три");
    assert.doesNotMatch(dialogOf(-1), /аллергия/);
    assert.match(dialogOf(-1), /пусто\\n<\/chat_memory>/);
  });

  await t.test("a repeated request to the model writes one note", async () => {
    let isFirst = true;
    next = () => {
      if (isFirst) {
        isFirst = false;
        throw new AxiosError("too big", "", undefined, undefined, {
          status: 413,
        } as any);
      }
      return call({ action: "запомнить", text: "раз", reply: "Ок" });
    };
    await ask("гуф запомни раз");
    assert.equal(notes().length, 1);
  });

  await t.test("written, but the answer was lost on the way", async () => {
    next = () => call({ action: "запомнить", text: "два", reply: "Ок" });
    bot.telegram.refusals = 2;
    const { text } = await ask("гуф запомни два");
    assert.match(text, /^📌 Запомнил №\d+: два$/);
    next = () => reply("ага");
    await ask("гуф четыре");
    assert.match(dialogOf(-1), /прежний больше/);
  });

  await t.test("someone else changed the list meanwhile", async () => {
    const other = notes()[0].number;
    next = () => {
      bot.memory
        .findOneAndUpdate(
          { _id: 7, "notes.number": other },
          {
            $inc: { version: 1 },
            $set: {
              "notes.$": {
                number: other,
                text: "чужая правка",
                at: new Date(),
              },
            },
          },
        )
        .lean()
        .then(
          () => {},
          () => {},
        );
      return call({ action: "запомнить", text: "пять", reply: "Ок" });
    };
    await ask("гуф запомни пять");
    next = () => reply("ага");
    await ask("гуф что там?");
    assert.match(dialogOf(-1), /№\d+ [^№]*чужая правка[^]*прежний больше/);
    await run(`/forget ${notes().at(-1).number}`);
  });

  await t.test("a note goes only after a clear yes", async () => {
    next = () => call({ action: "запомнить", text: "шесть", reply: "Ок" });
    await ask("гуф запомни шесть");
    const { number } = notes().at(-1);
    const questionOf = (index: number) =>
      String(bot.requests.at(index)!.body.messages.at(-1).content);
    let verdict = "нет";
    next = () =>
      questionOf(-1).endsWith("да или нет.")
        ? reply(verdict)
        : call({ action: "забыть", number, reply: "Стёр" });
    assert.equal(
      (await ask("гуф да забудь, проехали")).text,
      "Не понял, про какую заметку речь. Назови номер, он виден в /memory.",
    );
    assert.equal(notes().at(-1).number, number);
    verdict = "Да.";
    assert.equal(
      (await ask("гуф забудь это")).text,
      `Стёр\n\n🗑 Забыл №${number}: шесть`,
    );
    assert.match(questionOf(-1), new RegExp(`№${number}: «шесть»`));
    // Переспрос продолжает тот же запрос, поэтому прочитанное берётся из кеша
    const [first, second] = bot.requests
      .slice(-2)
      .map(({ body }) => body.messages);
    assert.equal(second.length, first.length);
    assert.deepEqual(second.slice(0, -1), first.slice(0, -1));
    assert.ok(second.at(-1).content.startsWith(first.at(-1).content));
    // В разговор он не попадает
    next = () => reply("ага");
    await ask("гуф ясно");
    assert.doesNotMatch(dialogOf(-1), /да или нет/);
  });

  await t.test("the base is down: the bot answers and admits it", async () => {
    bot.memory.state.failure = new Error("no base");
    next = () => reply("ага");
    assert.equal((await ask("гуф как дела")).text, "ага");
    next = () => call({ action: "запомнить", text: "три", reply: "Записал" });
    assert.match((await ask("гуф запомни три")).text, /память сейчас не отв/);
    assert.match((await run("/memory")).text, /память сейчас не отвечает/);
    bot.memory.state.failure = undefined;
    assert.equal(notes().length, 2);
  });

  await t.test("deciding whether to answer writes nothing", async () => {
    const replied = {
      reply_to_message: {
        message_id: bot.sent[0].id,
        date: 1_700_000_000,
        chat: { id: 7, type: "supergroup", title: "test" },
        from: { id: 1, is_bot: true, first_name: "Гуфовский" },
        text: bot.sent[0].text,
      },
    };
    const before = notes().length;
    let asked = 0;
    next = () => {
      asked += 1;
      return asked === 1
        ? call({ action: "запомнить", text: "лишнее", reply: "Ок" })
        : reply("чего?");
    };
    await ask("запомни уже", replied);
    assert.equal(asked, 2);
    assert.equal(notes().length, before);
    // Номер в сообщении, на которое отвечают, модели как раз полезен
    assert.match(dialogOf(-1), /<replied_message>[^]*№1/);
  });
});
