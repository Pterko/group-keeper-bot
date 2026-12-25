import assert from "node:assert/strict";
import { test } from "node:test";
import axios from "axios";
import { chatTool } from "./llama-prompt.js";
import { QwenDialogs, type QwenChatWish } from "./qwen.js";

test("every period the model may choose is understood", async (t) => {
  let parameters: object = {};
  const sent: any[] = [];
  t.mock.method(axios, "post", async (_url: string, body: any) => {
    sent.push(structuredClone(body));
    return {
      data: {
        choices: [
          {
            message:
              body.tool_choice === "auto"
                ? {
                    content: "",
                    tool_calls: [
                      {
                        function: {
                          name: "read_chat",
                          arguments: JSON.stringify(parameters),
                        },
                      },
                    ],
                  }
                : { content: "Пересказ." },
          },
        ],
        usage: { total_tokens: 100 },
      },
    };
  });
  const wishes: QwenChatWish[] = [];
  let stored: unknown;
  const read = async (wanted: object) => {
    parameters = wanted;
    const dialogs = new QwenDialogs({
      url: "http://llm.test/",
      key: "secret",
      opening: [],
      trim: (answer: string) => answer,
      chatTool,
    });
    const request = {
      chatId: 1,
      messageId: 1,
      question: "что было?",
      mayUseTools: true,
      buildTurn: async () => ({ text: "что было?", photos: [] }),
      readChat: async (wish: QwenChatWish) => {
        wishes.push(wish);
        return { result: "прочитано" };
      },
    };
    const { remember } = await dialogs.ask(request);
    remember("Пересказ.");
    await dialogs.ask({ ...request, messageId: 2 });
    const call = sent.at(-1).messages.find((message: any) => message.tool_calls)
      .tool_calls[0];
    stored = JSON.parse(call.function.arguments);
    wishes.pop();
    return wishes.pop();
  };

  const { period } = (chatTool.function.parameters as any).properties;
  const chosen = [];
  for (const value of period.enum) {
    // eslint-disable-next-line no-await-in-loop
    chosen.push(await read({ period: value, hours: 3 }));
    // В диалоге остаются слова из описания: иначе модель повторит то, чего в нём нет
    assert.equal((stored as any).period, value);
  }
  assert.deepEqual(chosen, [
    { period: "today" },
    { period: "yesterday" },
    { period: "hours", hours: 3 },
    { period: "missed" },
  ]);
  assert.deepEqual(await read({ period: "последние часы" }), {
    period: "today",
  });
  assert.deepEqual(await read({ period: " Вчера " }), { period: "yesterday" });
  assert.deepEqual(await read({ period: "missed" }), { period: "missed" });
  assert.deepEqual(await read({ period: "constructor", topic: " срач " }), {
    period: "today",
    topic: "срач",
  });
});
