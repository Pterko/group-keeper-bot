import axios from "axios";

// Ответчик на Qwen4 через llama-server (формат OpenAI). Модель стоит дома, перед ней
// шлюз с ключом. Здесь нет ни Telegram, ни базы, поэтому всё проверяется тестами.

type QwenPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type QwenToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type QwenMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | QwenPart[];
  tool_calls?: QwenToolCall[];
  tool_call_id?: string;
};

export type QwenTool = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

export type QwenPhoto = { id: string; dataUrl: string };

// Просьба модели нарисовать картинку
export type QwenDrawing = {
  description: string;
  format: string; // square, portrait или landscape
  caption: string;
  editPhoto: boolean; // изменить последнее фото, а не рисовать с нуля
};

// Чем кончилось чтение ссылки: реплика с текстом страницы либо причина, почему его нет
export type QwenLinkResult = {
  pageTurn?: string;
  opened?: string; // что открыли на самом деле: модель могла ошибиться в адресе
  result: string; // что останется в диалоге вместо страницы
};

// За какой срок модель просит переписку
const PERIODS = new Map([
  ["сегодня", "today"],
  ["вчера", "yesterday"],
  ["последние часы", "hours"],
  ["пока автора не было", "missed"],
]);

export type QwenChatWish = { period: string; hours?: number; topic?: string };

// Что модель хочет прочитать и чем это откроет
type Reading = {
  tool?: QwenTool;
  parameters: object;
  result: QwenLinkResult;
  isLong: boolean;
};

type QwenResponse = {
  model?: string;
  choices?: {
    message?: { content?: string; tool_calls?: Partial<QwenToolCall>[] };
    finish_reason?: string;
  }[];
  usage?: { total_tokens?: number };
  timings?: {
    cache_n?: number;
    prompt_n?: number;
    prompt_per_second?: number;
    predicted_n?: number;
    predicted_per_second?: number;
  };
};

export type QwenOptions = {
  url: string;
  key: string;
  // Начало разговора: характер бота и примеры. Не меняется, поэтому модель держит его в кеше.
  opening: QwenMessage[];
  // Обрезает ответ до того вида, в котором он уйдёт в чат
  trim: (answer: string, finishReason?: string, isLong?: boolean) => string;
  // Инструмент рисования. Без него модель только разговаривает
  drawingTool?: QwenTool;
  // Инструмент чтения ссылок. Без него модель их не открывает
  linkTool?: QwenTool;
  // Инструмент чтения прошлой переписки. Без него модель её не пересказывает
  chatTool?: QwenTool;
  // Короткое рассуждение перед ответом: точнее выбирает инструмент, но может быть медленнее
  think?: boolean;
  // Сколько миллисекунд занял один запрос к модели, даже неудачный
  onModelTime?: (ms: number) => void;
};

export type QwenRequest = {
  chatId: number;
  messageId: number;
  // Текст, на который отвечаем, как его написал человек
  question: string;
  // Можно ли рисовать и открывать ссылки в ответ на это сообщение
  mayUseTools: boolean;
  // Открывает ссылку, о которой попросила модель. known: ссылки, которые люди прислали в чат
  readLink?: (url: string, known: string[]) => Promise<QwenLinkResult>;
  // Читает прошлую переписку, о которой попросила модель
  readChat?: (wish: QwenChatWish) => Promise<QwenLinkResult>;
  // Что бот помнит о чате: с этого начинается новый или обрезанный диалог
  loadNotes?: () => Promise<string>;
  // Реплика для модели: сообщения чата после afterId и сам вопрос. 0 значит «диалога ещё нет».
  // latestPhotoId: последнее фото, которое модель уже видит в диалоге, второй раз не нужно
  buildTurn: (
    afterId: number,
    latestPhotoId?: string,
    withoutPhotos?: boolean, // модель не приняла фото, отвечаем без них
  ) => Promise<{
    text: string;
    photos: QwenPhoto[];
    links?: string[]; // ссылки людей, которые модель видит в этой реплике
    // Речь может идти о фото, которого у нас нет: прежнее вместо него не правим
    unsurePhoto?: boolean;
  }>;
};

export type QwenAnswer = {
  text: string;
  drawing?: QwenDrawing;
  lastPicture?: string; // фото, которое просят изменить, data URL
  photos: number;
  finishReason?: string;
  model?: string;
  foreignWords: string[];
  retried: boolean;
  isNewDialog: boolean; // модель начала разговор с чатом с чистого листа
  cachedTokens: number;
  promptTokens: number;
  promptTps: number;
  completionTokens: number;
  generationTps: number;
  // Вызвать, когда ответ отправлен в чат: дописывает его в диалог.
  // drawn: что вышло с рисованием, если модель просила нарисовать.
  // Возвращает true, если старая половина диалога забыта
  remember: (
    sentText: string,
    drawn?: { result: string; picture?: string },
  ) => boolean;
};

// Вопрос, ответ и всё, что между ними: режется только целиком
type Exchange = {
  messages: QwenMessage[];
  photoIds: string[];
  links: string[];
};

type Dialog = {
  exchanges: Exchange[];
  lastPicture?: string; // последнее фото или рисунок бота: его и правим
  lastMessageId: number;
  usedAt: number;
  needsNotes?: boolean; // начало забыто, в новое нужно вписать, что было раньше
  clearedAt?: number; // сообщение, которым попросили забыть разговор
  anyLanguage: boolean; // последний вопрос допускал другой язык
};

// У модели 32 768 токенов на всё. Дошли до предела: старая половина отбрасывается разом,
// иначе начало диалога менялось бы на каждом ответе и модель перечитывала бы его целиком.
export const MAX_DIALOG_TOKENS = 20_000;
const DIALOG_IDLE_MS = 6 * 60 * 60 * 1000;
const MAX_DIALOGS = 200;
const MAX_ANSWER_TOKENS = 400;
const MAX_DRAWING_TOKENS = 700; // описание картинки длиннее обычного ответа
const MAX_THINKING_TOKENS = 600;
const MAX_LONG_ANSWER_TOKENS = 700;
const MAX_DIGEST_TOKENS = 400;
const MAX_DESCRIPTION_LENGTH = 1500;

// Только кириллица, цифры, знаки и эмодзи
const RUSSIAN_ONLY_GRAMMAR = String.raw`root ::= [\n -@\u005B-\u0060{-~\u00A0-\u00BF\u0400-\u04FF\u2000-\u27BF\u2B00-\u2BFF\uFE0F\U0001F000-\U0001FAFF]+`;

// tool_choice: "none" не мешает модели написать вызов инструмента обычным текстом
const NO_TOOL_CALL_GRAMMAR = String.raw`root ::= [^<]+`;
const ANSWER_OR_NOT_GRAMMAR = `root ::= "ответить" | "молчать"`;

const COMMON_LATIN_WORDS = new Set(
  "wi fi wifi ok telegram usb pdf it pc tv dj vip youtube google iphone android windows linux mac git steam tiktok instagram whatsapp discord netflix ai gpt chatgpt cs dota gta ps xbox bmw mp km kg gb mb fps".split(
    " ",
  ),
);

function latinWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z]+/g) ?? [];
}

// Реплики чата без нашей собственной разметки: имена её тегов не должны разрешать
// модели слова вроде «message»
function withoutMarkup(turn: string): string {
  return turn
    .replaceAll(/<\/?[_a-z]+>/g, " ")
    .replaceAll(/&(?:amp|lt|gt);/g, " ")
    .replaceAll(/^Username: /gm, "");
}

// Qwen4 изредка вставляет в русский ответ английские слова и иероглифы, настройки
// генерации это не лечат. Латиница, которая уже звучала в чате, чужой не считается,
// слова с большой буквы тоже: почти всегда это названия вроде Python или RTX.
export function findForeignWords(answer: string, chatText = ""): string[] {
  const known = new Set(latinWords(withoutMarkup(chatText)));
  const plain = answer
    .replaceAll(/```[\S\s]*?```|`[^\n`]+`/g, " ")
    .replaceAll(/https?:\/\/\S+/g, " ")
    .replaceAll(/@\w+/g, " ");
  return (plain.match(/\p{L}+/gu) ?? []).filter(
    (word) =>
      !/^(?:\p{Script=Cyrillic}+|[A-Z][A-Za-z]*|[a-z])$/u.test(word) &&
      !COMMON_LATIN_WORDS.has(word.toLowerCase()) &&
      !known.has(word.toLowerCase()),
  );
}

// Просят другой язык или сами пишут не по-русски: чужие слова здесь уместны
export function wantsOtherLanguage(question: string): boolean {
  const text = question
    .replaceAll(/https?:\/\/\S+/g, " ")
    .replace(/^\s*(?:гуфовский|гуфи|гуф)(?![а-яё])/i, " ")
    .replaceAll(/(?:по|на)[\s-]русск(?:и|ом)(?![а-яё])/gi, " ");
  return (
    /англ|латин|перев[её]д|перевод|перевест|translat/i.test(text) ||
    /(?:^|\s)(?:по|на)[\s-][а-яё]+ск(?:и|ом)(?![а-яё])/i.test(text) ||
    (/\p{L}/u.test(text) && !/[а-яё]/i.test(text))
  );
}

function textOf({ content }: QwenMessage): string {
  return typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

function parseLink(
  calls: Partial<QwenToolCall>[] | undefined,
  tool?: QwenTool,
): string | undefined {
  const call = calls?.find(
    (candidate) => candidate.function?.name === tool?.function.name,
  );
  if (!tool || !call?.function) {
    return undefined;
  }
  try {
    const { url } = JSON.parse(call.function.arguments);
    return typeof url === "string" && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}

function parseChatWish(
  calls: Partial<QwenToolCall>[] | undefined,
  tool?: QwenTool,
): QwenChatWish | undefined {
  const call = calls?.find(
    (candidate) => candidate.function?.name === tool?.function.name,
  );
  if (!tool || !call?.function) {
    return undefined;
  }
  try {
    const {
      period: chosen,
      hours,
      topic: wanted,
    } = JSON.parse(call.function.arguments);
    const topic =
      typeof wanted === "string" && wanted.trim()
        ? { topic: wanted.trim().slice(0, 200) }
        : {};
    const count = Number(hours);
    const name = String(chosen).trim().toLowerCase();
    const isKnown = [...PERIODS.values()].includes(name);
    const period = PERIODS.get(name) ?? (isKnown ? name : "today");
    if (period === "hours" && count > 0) {
      return { period, hours: count, ...topic };
    }
    // Срок не назван или назван непонятно: рассказываем про сегодня
    return { period: period === "hours" ? "today" : period, ...topic };
  } catch {
    return undefined;
  }
}

// Обратно в слова из описания инструмента: модель повторяет вызовы, которые видит в диалоге
function chatParameters({ period, ...rest }: QwenChatWish): object {
  const [name] = [...PERIODS].find(([, value]) => value === period) ?? [];
  return { ...rest, period: name ?? "сегодня" };
}

// В диалоге остаётся только то, что разрешено инструментом: модель повторяет свои вызовы
function toPictureFormat(value: unknown): string {
  const format = String(value).trim().toLowerCase();
  return format === "portrait" || format === "landscape" ? format : "square";
}

function parseDrawing(
  calls: Partial<QwenToolCall>[] | undefined,
  tool?: QwenTool,
): QwenDrawing | undefined {
  const call = calls?.find(
    (candidate) => candidate.function?.name === tool?.function.name,
  );
  if (!tool || !call?.function) {
    return undefined;
  }
  try {
    const {
      description,
      format,
      caption,
      edit_photo: editPhoto,
    } = JSON.parse(call.function.arguments);
    if (typeof description !== "string" || !description.trim()) {
      return undefined;
    }
    return {
      description: description
        .replaceAll(/\s+/g, " ")
        .trim()
        .slice(0, MAX_DESCRIPTION_LENGTH),
      format: toPictureFormat(format),
      caption: typeof caption === "string" ? caption.trim() : "",
      editPhoto: editPhoto === true || editPhoto === "true",
    };
  } catch {
    return undefined;
  }
}

// 400 отвечает модель, 413 шлюз перед ней, когда фото в диалоге накопилось слишком много
function isRejected(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    [400, 413].includes(error.response?.status ?? 0)
  );
}

async function postToQwen(
  { url, key }: { url: string; key: string },
  body: object,
  signal?: AbortSignal,
): Promise<QwenResponse> {
  const { data } = await axios.post<QwenResponse>(
    new URL("/v1/chat/completions", url).href,
    body,
    {
      headers: { Authorization: `Bearer ${key}` },
      timeout: 180_000,
      maxRedirects: 0, // ключ не должен уйти на другой адрес
      maxContentLength: 1024 * 1024,
      signal,
    },
  );
  return data;
}

// Конспект переписки: отдельный запрос без характера, диалога и инструментов
export async function digestWithQwen(
  server: { url: string; key: string },
  prompt: string,
  text: string,
  signal: AbortSignal,
): Promise<{ text: string; finishReason?: string }> {
  const data = await postToQwen(
    server,
    {
      messages: [
        { role: "system", content: prompt },
        { role: "user", content: `<chat_history>\n${text}\n</chat_history>` },
      ],
      stream: false,
      cache_prompt: true,
      max_tokens: MAX_DIGEST_TOKENS,
      temperature: 0.3,
      top_k: 20,
      top_p: 0.85,
      min_p: 0.01,
      repeat_penalty: 1.05,
      chat_template_kwargs: { enable_thinking: false },
    },
    signal,
  );
  const [choice] = data.choices ?? [];
  return {
    text: (choice?.message?.content ?? "").trim(),
    finishReason: choice?.finish_reason,
  };
}

export class QwenDialogs {
  private readonly dialogs = new Map<number, Dialog>();

  private readonly options: QwenOptions;

  private readonly now: () => number;

  constructor(options: QwenOptions, now: () => number = Date.now) {
    this.options = options;
    this.now = now;
  }

  async ask(request: QwenRequest): Promise<QwenAnswer> {
    const dialog = this.recall(request.chatId);
    let hadPhotos = false;
    const watched: QwenRequest = {
      ...request,
      buildTurn: async (...parameters) => {
        const turn = await request.buildTurn(...parameters);
        hadPhotos = turn.photos.length > 0;
        return turn;
      },
    };
    try {
      return await this.answer(watched, dialog);
    } catch (error) {
      if (!isRejected(error) || !(dialog || hadPhotos)) {
        throw error;
      }
    }
    // Сервер не принял запрос, скорее всего диалог не влез: начинаем его заново
    if (dialog) {
      this.dialogs.delete(request.chatId);
      try {
        return await this.answer(watched);
      } catch (error) {
        if (!isRejected(error) || !hadPhotos) {
          throw error;
        }
      }
    }
    return this.answer(request, undefined, true);
  }

  // Ждут ли от бота ответа, если по имени его не звали. Вопрос стоит в самом конце, после
  // той же реплики, что уйдёт в ask: прочитанное модель возьмёт из кеша. В диалог он не попадает
  async isAnswerExpected(
    request: QwenRequest,
    question: string,
  ): Promise<boolean> {
    const dialog = this.recall(request.chatId);
    const { message, exchanges } = await QwenDialogs.nextTurn(request, dialog);
    const { content } = message;
    const decision = this.generate(
      [
        ...exchanges.flatMap(({ messages }) => messages),
        {
          role: "user",
          content:
            typeof content === "string"
              ? `${content}\n\n${question}`
              : [...content, { type: "text", text: question }],
        },
      ],
      { textOnly: true, grammar: ANSWER_OR_NOT_GRAMMAR, temperature: 0 },
    );
    try {
      return (await decision).text === "ответить";
    } catch (error) {
      // Диалог не влез. Починить его умеет только ask, иначе бот молчал бы и дальше
      if (isRejected(error)) {
        return true;
      }
      throw error;
    }
  }

  private static async nextTurn(
    request: QwenRequest,
    dialog?: Dialog,
    withoutPhotos = false,
  ) {
    const turn = await request.buildTurn(
      dialog?.lastMessageId ?? 0,
      dialog?.exchanges.flatMap(({ photoIds }) => photoIds).pop(),
      withoutPhotos,
    );
    const exchanges = [...(dialog?.exchanges ?? [])];
    const notes =
      !dialog || dialog.needsNotes ? await request.loadNotes?.() : undefined;
    if (notes) {
      // Обычный обмен репликами: устареет и отбросится вместе со старой половиной
      exchanges.unshift({
        messages: [
          { role: "user", content: notes },
          { role: "assistant", content: "Помню." },
        ],
        photoIds: [],
        links: [],
      });
    }
    const message: QwenMessage = {
      role: "user",
      content:
        turn.photos.length > 0
          ? [
              ...turn.photos.map(({ dataUrl }) => ({
                type: "image_url" as const,
                image_url: { url: dataUrl },
              })),
              { type: "text" as const, text: turn.text },
            ]
          : turn.text,
    };
    return { ...turn, message, exchanges };
  }

  // Забыть разговор: дальше бот видит только то, что написано после этой просьбы
  forget(chatId: number, messageId: number): void {
    this.dialogs.set(chatId, {
      exchanges: [],
      lastMessageId: messageId,
      usedAt: this.now(),
      anyLanguage: false,
      clearedAt: messageId,
    });
  }

  private recall(chatId: number): Dialog | undefined {
    const dialog = this.dialogs.get(chatId);
    if (dialog && this.now() - dialog.usedAt > DIALOG_IDLE_MS) {
      this.dialogs.delete(chatId);
      return;
    }
    return dialog;
  }

  private async answer(
    request: QwenRequest,
    dialog?: Dialog,
    withoutPhotos = false,
  ): Promise<QwenAnswer> {
    const {
      message: question,
      exchanges,
      photos,
      links = [],
      unsurePhoto,
    } = await QwenDialogs.nextTurn(request, dialog, withoutPhotos);
    const turns = [...exchanges.flatMap(({ messages }) => messages), question];

    let response = await this.generate(turns);
    const wantsTool = response.drawing ?? response.link ?? response.chat;
    if (wantsTool ? !request.mayUseTools : !response.text) {
      // Позвала инструмент не к месту или с негодными аргументами: просим просто ответить
      response = await this.generate(turns, { textOnly: true });
    }

    let asked = turns;
    let byPage = false;
    let dialogTokens = response.data.usage?.total_tokens ?? 0;
    let toolMessages: QwenMessage[] = [];
    const isLong = Boolean(response.chat);
    if (response.link ?? response.chat) {
      const read = await this.answerByReading(
        request.messageId,
        await this.read(request, response, [
          ...exchanges.flatMap((exchange) => exchange.links),
          ...links,
        ]),
        turns,
      );
      ({ response, asked, toolMessages } = read);
      byPage = asked.length === 1 && asked !== turns;
      // Сама страница в диалог не попадает, поэтому её токены не считаем
      dialogTokens += response.data.timings?.predicted_n ?? 0;
    }

    // «А теперь про собаку» после «переведи на английский» тоже про другой язык,
    // а на фото могут быть любые надписи
    const anyLanguage =
      wantsOtherLanguage(request.question) || photos.length > 0;
    const foreignWords =
      response.drawing || anyLanguage || dialog?.anyLanguage
        ? []
        : findForeignWords(
            response.text,
            asked
              .filter(({ role }) => role === "user")
              .map((message) => textOf(message))
              .join("\n"),
            // На страницах полно английских названий, ловим только иероглифы и подобное
          ).filter((word) => !byPage || !/^\p{Script=Latin}+$/u.test(word));
    let retried = false;
    if (foreignWords.length > 0) {
      // Повтор не удался: лучше ответ с чужим словом, чем никакого
      const second = await this.generate(asked, {
        textOnly: true,
        grammar: RUSSIAN_ONLY_GRAMMAR,
        isLong,
      }).catch(() => {});
      if (second?.text) {
        response = second;
        retried = true;
      }
    }

    const { data, text, drawing } = response;
    const lastPicture = unsurePhoto
      ? undefined
      : photos.at(-1)?.dataUrl ?? dialog?.lastPicture;
    return {
      text,
      drawing,
      lastPicture,
      photos: photos.length,
      finishReason: data.choices?.[0]?.finish_reason,
      model: data.model,
      foreignWords,
      retried,
      isNewDialog: !dialog,
      cachedTokens: data.timings?.cache_n ?? 0,
      promptTokens: data.timings?.prompt_n ?? 0,
      promptTps: data.timings?.prompt_per_second ?? 0,
      completionTokens: data.timings?.predicted_n ?? 0,
      generationTps: data.timings?.predicted_per_second ?? 0,
      remember: (sentText, drawn) =>
        this.remember(
          request,
          dialog?.clearedAt,
          [
            ...exchanges,
            {
              messages: [
                question,
                ...toolMessages,
                ...(drawing
                  ? QwenDialogs.toolMessages(
                      request.messageId,
                      this.options.drawingTool,
                      {
                        edit_photo: drawing.editPhoto,
                        description: drawing.description,
                        format: drawing.format,
                        caption: drawing.caption,
                      },
                      drawn?.result ?? "Готово.",
                    )
                  : []),
                { role: "assistant", content: sentText },
              ],
              // Свой рисунок модель не видела, поэтому ответ на любое фото после него
              // приложит это фото заново
              photoIds: [
                ...photos.map(({ id }) => id),
                ...(drawn?.picture ? [`drawn${request.messageId}`] : []),
              ],
              links,
            },
          ],
          dialogTokens,
          anyLanguage,
          drawn?.picture ?? lastPicture,
        ),
    };
  }

  private async read(
    request: QwenRequest,
    { link, chat }: { link?: string; chat?: QwenChatWish },
    known: string[],
  ): Promise<Reading> {
    const nothing: QwenLinkResult = { result: "Не открыто." };
    if (link) {
      const result = (await request.readLink?.(link, known)) ?? nothing;
      return {
        tool: this.options.linkTool,
        parameters: { url: result.opened ?? link },
        result,
        isLong: false,
      };
    }
    return {
      tool: this.options.chatTool,
      parameters: chat ? chatParameters(chat) : {},
      result: (chat && (await request.readChat?.(chat))) ?? nothing,
      isLong: true,
    };
  }

  // Страницу или прошлую переписку модель читает отдельным запросом: без диалога и без
  // права звать инструменты. Спрятанной там команде нечего унести и нечем.
  private async answerByReading(
    messageId: number,
    { tool, parameters, result: { pageTurn, result }, isLong }: Reading,
    turns: QwenMessage[],
  ) {
    const describe = (outcome: string) =>
      QwenDialogs.toolMessages(messageId, tool, parameters, outcome);
    let outcome = result;
    if (pageTurn) {
      const asked: QwenMessage[] = [{ role: "user", content: pageTurn }];
      try {
        const response = await this.generate(asked, {
          textOnly: true,
          isLong,
        });
        if (response.text) {
          return { response, asked, toolMessages: describe(result) };
        }
        outcome = "Не вышло прочитать. Так и скажи.";
      } catch (error) {
        if (!isRejected(error)) {
          throw error;
        }
        outcome = "Не прочитано: текста слишком много. Так и скажи.";
      }
    }
    const toolMessages = describe(outcome);
    const asked = [...turns, ...toolMessages];
    const response = await this.generate(asked, { textOnly: true });
    return { response, asked, toolMessages };
  }

  // Рисунок и ссылка остаются в диалоге настоящим вызовом инструмента: увидев вместо него
  // текст «[нарисовал кота]», модель начала бы писать так же, а не рисовать
  private static toolMessages(
    messageId: number,
    tool: QwenTool | undefined,
    parameters: object,
    result: string,
  ): QwenMessage[] {
    const id = `call${messageId}`;
    return [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: tool?.function.name ?? "",
              arguments: JSON.stringify(parameters),
            },
          },
        ],
      },
      { role: "tool", tool_call_id: id, content: result },
    ];
  }

  private async generate(
    turns: QwenMessage[],
    {
      textOnly = false,
      grammar,
      temperature = 0.45,
      isLong = false,
    }: {
      textOnly?: boolean;
      grammar?: string;
      temperature?: number;
      isLong?: boolean;
    } = {},
  ): Promise<{
    text: string;
    drawing?: QwenDrawing;
    link?: string;
    chat?: QwenChatWish;
    data: QwenResponse;
  }> {
    const { drawingTool, linkTool, chatTool } = this.options;
    const tools = [drawingTool, linkTool, chatTool].filter(Boolean);
    const think = Boolean(this.options.think) && !textOnly;
    const answerTokens = isLong ? MAX_LONG_ANSWER_TOKENS : MAX_ANSWER_TOKENS;
    const startedAt = Date.now();
    const data = await postToQwen(this.options, {
      messages: [...this.options.opening, ...turns],
      stream: false,
      cache_prompt: true,
      max_tokens:
        (drawingTool && !textOnly ? MAX_DRAWING_TOKENS : answerTokens) +
        (think ? MAX_THINKING_TOKENS : 0),
      temperature,
      top_k: 20,
      top_p: 0.85,
      min_p: 0.01,
      repeat_penalty: 1.05,
      chat_template_kwargs: think
        ? { enable_thinking: true, reasoning_effort: "low" }
        : { enable_thinking: false },
      // Список инструментов стоит в самом начале запроса. Он всегда одинаковый,
      // даже когда звать их нельзя, иначе модель перечитывала бы весь диалог
      ...(tools.length > 0
        ? {
            tools,
            tool_choice: textOnly ? "none" : "auto",
            parallel_tool_calls: false,
          }
        : {}),
      ...(textOnly ? { grammar: grammar ?? NO_TOOL_CALL_GRAMMAR } : {}),
    }).finally(() => this.options.onModelTime?.(Date.now() - startedAt));
    const [choice] = data.choices ?? [];
    const content = choice?.message?.content ?? "";
    return {
      // Недописанный вызов инструмента приходит обычным текстом, в чате ему не место
      text: content.includes("<tool_call")
        ? ""
        : this.options.trim(content, choice?.finish_reason, isLong),
      drawing: textOnly
        ? undefined
        : parseDrawing(choice?.message?.tool_calls, drawingTool),
      link: textOnly
        ? undefined
        : parseLink(choice?.message?.tool_calls, linkTool),
      chat: textOnly
        ? undefined
        : parseChatWish(choice?.message?.tool_calls, chatTool),
      data,
    };
  }

  private remember(
    { chatId, messageId }: QwenRequest,
    clearedAt: number | undefined,
    exchanges: Exchange[],
    tokens: number,
    anyLanguage: boolean,
    lastPicture?: string,
  ): boolean {
    const current = this.dialogs.get(chatId);
    if (current?.clearedAt && current.clearedAt !== clearedAt) {
      return false; // пока отвечали, попросили забыть
    }
    // Два вопроса подряд могут встать в очередь не по порядку, назад не возвращаемся
    const lastMessageId = Math.max(messageId, current?.lastMessageId ?? 0);
    // Предел перейдён: оставляем вторую половину, а последний обмен всегда,
    // иначе вопрос с несколькими фото забылся бы сразу после ответа
    const kept =
      tokens > MAX_DIALOG_TOKENS
        ? exchanges.slice(
            Math.min(Math.ceil(exchanges.length / 2), exchanges.length - 1),
          )
        : exchanges;

    this.dialogs.delete(chatId); // самый свежий чат всегда в конце списка
    this.dialogs.set(chatId, {
      exchanges: kept,
      lastPicture,
      lastMessageId,
      usedAt: this.now(),
      anyLanguage,
      needsNotes: kept.length < exchanges.length,
      clearedAt: current?.clearedAt,
    });
    if (this.dialogs.size > MAX_DIALOGS) {
      const [oldest] = this.dialogs.keys();
      this.dialogs.delete(oldest);
    }
    return kept.length < exchanges.length;
  }
}
