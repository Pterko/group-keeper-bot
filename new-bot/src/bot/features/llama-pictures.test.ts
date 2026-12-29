import assert from "node:assert/strict";
import { test } from "node:test";
import { PICTURE_LIMITS } from "#root/bot/helpers/picture-quota.js";
import { createTestBot, photoSizes } from "./llama-test-bot.js";

const image = (name: string) => ({
  type: "image_url",
  image_url: {
    url: `data:image/jpeg;base64,${Buffer.from(name).toString("base64")}`,
  },
});
const imagesOf = (request: any) => {
  const { content } = request.body.messages.at(-1);
  return Array.isArray(content)
    ? content.filter(({ type }: any) => type === "image_url")
    : [];
};
const textOf = (request: any) => {
  const { content } = request.body.messages.at(-1);
  return Array.isArray(content) ? content.at(-1).text : content;
};

test("the bot sees photos and draws", async (t) => {
  const { person } = PICTURE_LIMITS;
  PICTURE_LIMITS.person = 10;
  t.after(() => {
    PICTURE_LIMITS.person = person;
  });
  const drawCall = {
    choices: [
      {
        message: {
          content: "",
          tool_calls: [
            {
              function: {
                name: "draw_picture",
                arguments: JSON.stringify({
                  description: "рыжая лиса на снегу",
                  caption: "Лови *лису*",
                }),
              },
            },
          ],
        },
      },
    ],
  };
  const bot = await createTestBot(
    t,
    {
      LLM_URL: "http://llm.test:8080",
      LLM_KEY: "new-key",
      CF_ACCOUNT_ID: "acc",
      CF_AI_TOKEN: "cf-key",
    },
    (body) => {
      const last = JSON.stringify(body.messages.at(-1));
      return /нарисуй/.test(last) && body.tool_choice === "auto"
        ? drawCall
        : { choices: [{ message: { content: "Вижу." } }] };
    },
  );

  // Фото, следом вопрос
  await bot.say("Аня", undefined, { photo: photoSizes("fox") });
  await bot.say("Аня", "гуф что тут на картинке?");
  await bot.settled(1);
  assert.deepEqual(imagesOf(bot.requests[0]), [image("fox")]);
  assert.match(textOf(bot.requests[0]), /Аня: \[фото\]/);

  // Два фото подряд
  await bot.say("Аня", undefined, { photo: photoSizes("shop1") });
  await bot.say("Аня", undefined, { photo: photoSizes("shop2") });
  await bot.say("Аня", "гуф а это?");
  await bot.settled(2);
  assert.deepEqual(imagesOf(bot.requests[1]), [image("shop1"), image("shop2")]);

  // Ответ на старое фото, потом ещё вопрос о нём же
  const reply = { reply_to_message: { photo: photoSizes("fox") } };
  await bot.say("Аня", "гуф а вот тут что?", reply);
  await bot.settled(3);
  assert.deepEqual(imagesOf(bot.requests[2]), [image("fox")]);
  await bot.say("Аня", "гуф а какого цвета?", reply);
  await bot.settled(4);
  assert.deepEqual(imagesOf(bot.requests[3]), []);
  assert.match(textOf(bot.requests[3]), /последнем фото/);

  // Обращение в подписи и обычный вопрос без фото
  await bot.say("Аня", undefined, {
    photo: photoSizes("dog"),
    caption: "Гуф, оцени",
  });
  await bot.settled(5);
  assert.deepEqual(imagesOf(bot.requests[4]), [image("dog")]);
  assert.match(textOf(bot.requests[4]), /Текст: Гуф, оцени/);
  await bot.say("Аня", "гуф как дела?");
  await bot.settled(6);
  assert.deepEqual(imagesOf(bot.requests[5]), []);

  // Рисование: в Cloudflare уходит только описание
  await bot.say("Аня", "гуф нарисуй лису");
  await bot.settled(7);
  assert.deepEqual(bot.drawn, ["рыжая лиса на снегу"]);
  assert.equal(bot.sent[6].caption, "Лови <i>лису</i>");
  assert.ok(bot.sent[6].photo);
  assert.equal(bot.stored.at(-1).message.caption, "Лови *лису*");

  // Десятая картинка последняя
  for (let index = 8; index <= 17; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await bot.say("Аня", "гуф нарисуй лису");
    // eslint-disable-next-line no-await-in-loop
    await bot.settled(index);
  }
  assert.equal(bot.drawn.length, 10);
  assert.match(bot.sent[16].text, /лимит картинок исчерпан/);

  // Альбом с подписью: видны все фото
  await bot.say("Боря", undefined, {
    photo: photoSizes("album2"),
    media_group_id: "g",
  });
  await bot.say("Боря", undefined, {
    photo: photoSizes("album1"),
    media_group_id: "g",
    caption: "гуф что тут?",
  });
  await bot.settled(18);
  assert.deepEqual(imagesOf(bot.requests[17]), [
    image("album2"),
    image("album1"),
  ]);

  // Фото не скачалось, Cloudflare не ответил: бот не молчит
  await bot.say("Боря", undefined, {
    photo: photoSizes("lost"),
    caption: "гуф а это?",
  });
  await bot.settled(19);
  assert.deepEqual(imagesOf(bot.requests[18]), []);
  assert.match(textOf(bot.requests[18]), /Фото не загрузилось/);
  drawCall.choices[0].message.tool_calls[0].function.arguments = JSON.stringify(
    { description: "сбой", caption: "а" },
  );
  await bot.say("Боря", "гуф нарисуй лису");
  await bot.settled(20);
  assert.match(bot.sent[19].text, /Кисточка сломалась/);
  await bot.say("Боря", "гуф ладно");
  await bot.settled(21);
  assert.match(JSON.stringify(bot.requests[20].body), /временный сбой/);

  // Правка: сначала присланное фото, потом собственный рисунок
  const edit = (description: string) => {
    drawCall.choices[0].message.tool_calls[0].function.arguments =
      JSON.stringify({ edit_photo: true, description, caption: "Готово" });
  };
  edit("колпак");
  await bot.say("Боря", undefined, {
    photo: photoSizes("real"),
    caption: "гуф нарисуй ему колпак",
  });
  await bot.settled(22);
  edit("борода");
  await bot.say("Боря", "гуф нарисуй ему ещё бороду");
  await bot.settled(23);
  assert.deepEqual(bot.edited.slice(-2), ["1184x880", "880x1184"]);
  assert.match(bot.drawn.at(-1) ?? "", /^борода\nKeep/);
  assert.ok(bot.sent[22].photo);

  // Новое фото не скачалось или о нём не спросили прямо: прежнее не трогаем
  const pictures = bot.drawn.length;
  await bot.say("Боря", undefined, {
    photo: photoSizes("lost"),
    caption: "гуф нарисуй ему усы",
  });
  await bot.settled(24);
  await bot.say("Аня", undefined, { photo: photoSizes("real") });
  await bot.say("Аня", "лол");
  await bot.say("Боря", "гуф нарисуй ему усы");
  await bot.settled(25);
  assert.equal(bot.drawn.length, pictures);
  assert.match(bot.sent[23].text, /какое фото править/);
  assert.match(bot.sent[24].text, /какое фото править/);

  // Новые картинки у Ани кончились, а правка фото считается отдельно
  edit("шляпа");
  await bot.say("Аня", undefined, {
    photo: photoSizes("real"),
    caption: "гуф нарисуй ему шляпу",
  });
  await bot.settled(26);
  assert.ok(bot.sent[25].photo);
  assert.equal(bot.records[25].kind, "edit");
  assert.equal(bot.records[25].cloudflare, true);

  // Начало запроса всегда одно и то же, иначе кеш модели бесполезен
  for (const { body } of bot.requests) {
    assert.deepEqual(body.tools, bot.requests[0].body.tools);
    assert.deepEqual(body.messages[0], bot.requests[0].body.messages[0]);
  }
  assert.equal(bot.requests[0].body.tools.length, 2);
  assert.doesNotMatch(bot.logs.join("\n"), /new-key|cf-key|1:test/);
});
