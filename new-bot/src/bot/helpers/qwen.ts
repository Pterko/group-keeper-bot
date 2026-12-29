import axios from "axios";
import { postToQwen, type QwenServer } from "./qwen-server.js";

// Ответчик на Qwen4 (формат OpenAI). Модель стоит дома, перед ней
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

// Просьба модели запомнить, исправить или забыть. Аргументы могут быть неполными: что с
// ними делать, решает программа
export type QwenMemoryWish = {
  action: string; // запомнить, исправить, забыть или пусто, если не разобрать
  number?: number; // какую заметку
  text: string;
  reply: string; // что бот скажет в чат
};

// Что чат просил запомнить. version меняется с каждой правкой списка
export type QwenMemory = {
  version: number;
  start: string; // для начала разговора, пусто, если помнить нечего
  update: string; // когда список изменился посреди разговора
};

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

// Один ответ модели, уже разобранный
type QwenGenerated = {
  text: string;
  drawing?: QwenDrawing;
  link?: string;
  chat?: QwenChatWish;
  memory?: QwenMemoryWish;
  calledTool: boolean;
  data: QwenResponse;
};

export type QwenOptions = QwenServer & {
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
  // Инструмент долгой памяти. Без него модель помнит только разговор
  memoryTool?: QwenTool;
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
  // Что просили запомнить надолго. undefined: узнать не вышло, попробуем в следующий раз
  loadMemory?: () => Promise<QwenMemory | undefined>;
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

// Чем кончилось то, о чём просила модель
type QwenDone = {
  result: string;
  picture?: string;
  memoryVersion?: number; // версия списка после правки, если она была
};

export type QwenAnswer = {
  text: string;
  drawing?: QwenDrawing;
  memory?: QwenMemoryWish;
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
  // done: что вышло, если модель просила нарисовать или запомнить.
  // Возвращает true, если старая половина диалога забыта
  remember: (sentText: string, done?: QwenDone) => boolean;
};

// Что модель знает о долгой памяти чата
type SeenMemory = {
  start: string; // список в начале разговора. Не меняется, иначе всё после него читалось бы заново
  version?: number; // какую версию списка модель видела последней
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
  memory?: SeenMemory;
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
const MAX_DECISION_TOKENS = 16;
const MAX_DESCRIPTION_LENGTH = 1500;
const WARM_UP_PAUSE_MS = 10 * 60 * 1000;
const WARM_UP_TIMEOUT_MS = 30_000;

// Общие для всех запросов настройки генерации. presence_penalty назван явно:
// у сервера для режима без рассуждений свой, 1,5, с ним ответы другие
const SAMPLING = {
  top_k: 20,
  top_p: 0.85,
  min_p: 0.01,
  presence_penalty: 0,
  repeat_penalty: 1.05,
};

// Что делать с инструментами. use: модель может их позвать. ignore: список в запросе
// остаётся, иначе сменилось бы самое его начало и модель перечитала бы весь диалог, но
// вызов ни к чему не приведёт. none: списка нет вовсе, позвать нечего
type ToolMode = "use" | "ignore" | "none";

type GenerateOptions = {
  tools?: ToolMode;
  temperature?: number;
  isLong?: boolean;
  maxTokens?: number;
};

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

function rewriteInRussian(foreignWords: string[]): string {
  const words = foreignWords.slice(0, 10).join(", ");
  return `Напиши свой последний ответ ещё раз, но целиком по-русски, без слов: ${words}. Смысл и тон те же. Пришли только сам ответ.`;
}

// «Записал» без вызова инструмента: на деле ничего не изменилось. Это слова самой модели, и
// по ним только переспрашиваем её, о чём просили
const CLAIMS_TO_REMEMBER =
  /(?:^|[^а-яё])(?:записал|записано|запомнил|запишу|запомню|зафиксировал|забыл|убрал|удалил|вычеркнул|ст[её]р|исправил|поправил|обновил)(?![а-яё])/i;

const MEMORY_WANTED_QUESTION = `Не отвечай автору последнего <target_message>, а реши, просит ли он тебя прямо сейчас запомнить, исправить или забыть что-то конкретное.
да: он даёт тебе такое поручение.
нет: он спрашивает, что ты помнишь или записал, шутит, говорит оборотом вроде «да забудь, проехали», просит о другом или просто разговаривает.
Напиши одно слово: да или нет.`;

// Дописывает вопрос в конец последней реплики: всё до него модель возьмёт из кеша
function withQuestion(turns: QwenMessage[], question: string): QwenMessage[] {
  const { content = "", ...last } = turns.at(-1) ?? { role: "user" as const };
  return [
    ...turns.slice(0, -1),
    {
      ...last,
      content:
        typeof content === "string"
          ? `${content}\n\n${question}`
          : [...content, { type: "text", text: question }],
    },
  ];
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

const MEMORY_ACTIONS = ["запомнить", "исправить", "забыть"];

const trimmed = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

// Позвала и ошиблась в аргументах: всё равно считается просьбой. Иначе бот ответил бы
// обычными словами «запомнил», ничего не записав
function parseMemory(
  calls: Partial<QwenToolCall>[] | undefined,
  tool?: QwenTool,
): QwenMemoryWish | undefined {
  const call = calls?.find(
    (candidate) => candidate.function?.name === tool?.function.name,
  );
  if (!tool || !call?.function) {
    return undefined;
  }
  let given: Record<string, unknown> = {};
  try {
    given = JSON.parse(call.function.arguments) ?? {};
  } catch {
    // останется пустая просьба
  }
  // «№7», «7» и 7 значат одно и то же
  const action = trimmed(given.action).toLowerCase();
  const [digits] = /\d{1,9}/.exec(String(given.number ?? "")) ?? [];
  return {
    // «запомни» вместо «запомнить» тоже годится, непонятное становится пустым
    action:
      MEMORY_ACTIONS.find((name) => action.startsWith(name.slice(0, 4))) ?? "",
    ...(digits ? { number: Number(digits) } : {}),
    text: trimmed(given.text).slice(0, MAX_DESCRIPTION_LENGTH),
    reply: trimmed(given.reply),
  };
}

// 400 отвечает модель, 413 шлюз перед ней, когда фото в диалоге накопилось слишком много
function isRejected(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    [400, 413].includes(error.response?.status ?? 0)
  );
}

// Конспект переписки: отдельный запрос без характера, диалога и инструментов
export async function digestWithQwen(
  server: QwenServer,
  prompt: string,
  text: string,
  signal: AbortSignal,
): Promise<{ text: string; finishReason?: string }> {
  const data = await postToQwen<QwenResponse>(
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
      ...SAMPLING,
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

  // Начало разговора в последнем прогреве, в токенах. undefined: ещё не прогревали
  private openingTokens?: number;

  private needsWarmUp = false;

  private warmedUpAt = Number.NEGATIVE_INFINITY;

  constructor(options: QwenOptions, now: () => number = Date.now) {
    this.options = options;
    this.now = now;
  }

  async ask(request: QwenRequest): Promise<QwenAnswer> {
    const answer = await this.askAgainIfRejected(request);
    this.warmUp();
    return answer;
  }

  // Сервер модели запоминает разговор только целиком, а начало, общее для всех чатов, сам
  // не выделяет: каждый новый чат ждал бы, пока оно прочитается заново. Посылаем одно начало,
  // и дальше оно берётся из кеша. Нужно это после перезапуска модели или смены начала,
  // поэтому шлём, только когда видим, что начало прочитано заново, и после ответа людям
  private warmUp(): void {
    const { opening } = this.options;
    // Последний пример кончается ответом бота. Без него запрос выглядит как обычный вопрос
    const end = opening.map(({ role }) => role).lastIndexOf("user") + 1;
    if (
      !this.needsWarmUp ||
      end === 0 ||
      this.now() - this.warmedUpAt < WARM_UP_PAUSE_MS
    ) {
      return;
    }
    this.needsWarmUp = false;
    this.warmedUpAt = this.now();
    postToQwen<QwenResponse>(
      this.options,
      this.buildBody(opening.slice(0, end), { maxTokens: 1 }),
      undefined,
      WARM_UP_TIMEOUT_MS,
    )
      .then(({ timings }) => {
        this.openingTokens = (timings?.cache_n ?? 0) + (timings?.prompt_n ?? 0);
      })
      .catch(() => {
        this.needsWarmUp = true; // ответы работают и так, попробуем после паузы
      });
  }

  private noticeColdOpening({ timings }: QwenResponse): void {
    if (
      this.openingTokens === undefined ||
      (timings?.cache_n ?? 0) < this.openingTokens * 0.9
    ) {
      this.needsWarmUp = true;
    }
  }

  private async askAgainIfRejected(request: QwenRequest): Promise<QwenAnswer> {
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
    const turns = await this.turnsWithQuestion(request, question);
    try {
      const { text, calledTool } = await this.decide(turns);
      // Уже тянется рисовать или открывать ссылку: значит, просят его
      const isExpected = calledTool || /^[^а-яё]*ответить/i.test(text);
      if (!isExpected) {
        this.warmUp(); // иначе прогреет ask, он пойдёт следом
      }
      return isExpected;
    } catch (error) {
      // Диалог не влез. Починить его умеет только ask, иначе бот молчал бы и дальше
      if (isRejected(error)) {
        return true;
      }
      throw error;
    }
  }

  // Точно ли автор просит то, что модель собралась сделать. Всё, кроме одного слова «да», значит нет
  async isConfirmed(request: QwenRequest, question: string): Promise<boolean> {
    return this.saysYes(await this.turnsWithQuestion(request, question));
  }

  private async saysYes(turns: QwenMessage[]): Promise<boolean> {
    let decision = await this.decide(turns);
    if (decision.calledTool) {
      // Снова позвала инструмент вместо ответа: без них он дольше, зато будет словом
      decision = await this.decide(turns, "none");
    }
    return /^[^а-яё]*да[^а-яё]*$/i.test(decision.text);
  }

  private decide(turns: QwenMessage[], tools: "ignore" | "none" = "ignore") {
    return this.generate(turns, {
      tools,
      temperature: 0,
      maxTokens: MAX_DECISION_TOKENS,
    });
  }

  private async turnsWithQuestion(
    request: QwenRequest,
    question: string,
  ): Promise<QwenMessage[]> {
    const { message, start, exchanges } = await QwenDialogs.nextTurn(
      request,
      this.recall(request.chatId),
    );
    return withQuestion(
      [...start, ...exchanges.flatMap(({ messages }) => messages), message],
      question,
    );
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
    const { seen, update } = QwenDialogs.lookAtMemory(
      await request.loadMemory?.(),
      dialog,
    );
    const text = update ? `${update}\n\n${turn.text}` : turn.text;
    const message: QwenMessage = {
      role: "user",
      content:
        turn.photos.length > 0
          ? [
              ...turn.photos.map(({ dataUrl }) => ({
                type: "image_url" as const,
                image_url: { url: dataUrl },
              })),
              { type: "text" as const, text },
            ]
          : text,
    };
    const start: QwenMessage[] = seen.start
      ? [
          { role: "user", content: seen.start },
          { role: "assistant", content: "Помню." },
        ]
      : [];
    return { ...turn, message, start, exchanges, seen };
  }

  // Список заметок стоит в начале разговора и до его конца не меняется. Изменился в базе:
  // новый список приходит вместе с вопросом, это дешевле, чем перечитать весь разговор
  private static lookAtMemory(
    memory?: QwenMemory,
    dialog?: Dialog,
  ): { seen: SeenMemory; update?: string } {
    const seen = dialog?.memory ?? { start: "" };
    if (!memory) {
      return { seen };
    }
    const { version, start, update } = memory;
    if (!dialog || dialog.exchanges.length === 0) {
      return { seen: { start, version } };
    }
    return {
      seen: { start: dialog.needsNotes ? start : seen.start, version },
      // Начало обрезанного разговора свежее, но в оставшейся половине мог быть прежний список
      update: version === (seen.version ?? 0) ? undefined : update,
    };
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
      start,
      exchanges,
      seen,
      photos,
      links = [],
      unsurePhoto,
    } = await QwenDialogs.nextTurn(request, dialog, withoutPhotos);
    const turns = [
      ...start,
      ...exchanges.flatMap(({ messages }) => messages),
      question,
    ];

    let response = await this.generate(turns);
    const wantsTool =
      response.drawing ?? response.link ?? response.chat ?? response.memory;
    if (wantsTool ? !request.mayUseTools : !response.text) {
      // Позвала инструмент не к месту или с негодными аргументами: просим просто ответить
      response = await this.generate(turns, { tools: "none" });
    } else if (!wantsTool && request.mayUseTools) {
      response = await this.saveIfPromised(turns, response);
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
    const chatText = asked
      .filter(({ role }) => role === "user")
      .map((message) => textOf(message))
      .join("\n");
    // На страницах полно английских названий, ловим только иероглифы и подобное
    const foreignIn = (text: string) =>
      findForeignWords(text, chatText).filter(
        (word) => !byPage || !/^\p{Script=Latin}+$/u.test(word),
      );
    const foreignWords =
      response.drawing || response.memory || anyLanguage || dialog?.anyLanguage
        ? []
        : foreignIn(response.text);
    let retried = false;
    if (foreignWords.length > 0) {
      // Повтор не удался или не лучше: пусть будет ответ с чужим словом, чем никакого
      const second = await this.sayInWords(
        [
          ...asked,
          { role: "assistant", content: response.text },
          { role: "user", content: rewriteInRussian(foreignWords) },
        ],
        { byPage, isLong },
      ).catch(() => {});
      if (second?.text && foreignIn(second.text).length < foreignWords.length) {
        response = second;
        retried = true;
      }
    }

    const { data, text, drawing, memory } = response;
    const lastPicture = unsurePhoto
      ? undefined
      : photos.at(-1)?.dataUrl ?? dialog?.lastPicture;
    return {
      text,
      drawing,
      memory,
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
      remember: (sentText, done) =>
        this.remember(
          request,
          dialog?.clearedAt,
          // Свою правку модель видит и так. Но если список успел поменять кто-то ещё, версия
          // уйдёт дальше чем на шаг, и в следующий раз он придёт целиком
          done?.memoryVersion !== undefined &&
            done.memoryVersion === (seen.version ?? Number.NaN) + 1
            ? { ...seen, version: done.memoryVersion }
            : seen,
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
                      done?.result ?? "Готово.",
                    )
                  : []),
                // Непонятый вызов не показываем: модель повторила бы его
                ...(memory?.action
                  ? QwenDialogs.toolMessages(
                      request.messageId,
                      this.options.memoryTool,
                      memory,
                      done?.result ?? "Готово.",
                    )
                  : []),
                { role: "assistant", content: sentText },
              ],
              // Свой рисунок модель не видела, поэтому ответ на любое фото после него
              // приложит это фото заново
              photoIds: [
                ...photos.map(({ id }) => id),
                ...(done?.picture ? [`drawn${request.messageId}`] : []),
              ],
              links,
            },
          ],
          dialogTokens,
          anyLanguage,
          done?.picture ?? lastPicture,
        ),
    };
  }

  // Говорит, что записала, а сама не записала. Просили: даём ещё одну попытку, а не выйдет,
  // пустая просьба заставит программу честно сказать, что она не поняла
  private async saveIfPromised(
    turns: QwenMessage[],
    first: QwenGenerated,
  ): Promise<QwenGenerated> {
    const { memoryTool } = this.options;
    if (!memoryTool || !CLAIMS_TO_REMEMBER.test(first.text)) {
      return first;
    }
    const isWanted = await this.saysYes(
      withQuestion(turns, MEMORY_WANTED_QUESTION),
    ).catch(() => false);
    if (!isWanted) {
      return first;
    }
    const second = await this.generate(
      withQuestion(
        turns,
        `Автор просит запомнить, исправить или забыть. Вызови ${memoryTool.function.name}.`,
      ),
    ).catch(() => {});
    return second?.memory
      ? second
      : { ...first, memory: { action: "", text: "", reply: "" } };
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
        const response = await this.generate(asked, { tools: "none", isLong });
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
    const response = await this.sayInWords(asked);
    return { response, asked, toolMessages };
  }

  // Ответ только словами. Позвала инструмент: вызов выбрасываем и просим ещё раз, уже
  // без инструментов. Чужую страницу модель с ними не читает вовсе
  private async sayInWords(
    turns: QwenMessage[],
    { byPage = false, isLong = false } = {},
  ) {
    const response = byPage
      ? undefined
      : await this.generate(turns, { tools: "ignore", isLong });
    return response?.text && !response.calledTool
      ? response
      : this.generate(turns, { tools: "none", isLong });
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

  private buildBody(
    messages: QwenMessage[],
    {
      tools: mode = "use",
      temperature = 0.45,
      isLong = false,
      maxTokens,
    }: GenerateOptions,
  ): object {
    const { drawingTool, linkTool, chatTool, memoryTool } = this.options;
    const tools = [drawingTool, linkTool, chatTool, memoryTool].filter(Boolean);
    const mayCall = mode === "use";
    const think = Boolean(this.options.think) && mayCall;
    const answerTokens = isLong ? MAX_LONG_ANSWER_TOKENS : MAX_ANSWER_TOKENS;
    return {
      messages,
      stream: false,
      cache_prompt: true,
      max_tokens:
        maxTokens ??
        (drawingTool && mayCall ? MAX_DRAWING_TOKENS : answerTokens) +
          (think ? MAX_THINKING_TOKENS : 0),
      temperature,
      ...SAMPLING,
      chat_template_kwargs: think
        ? { enable_thinking: true, reasoning_effort: "low" }
        : { enable_thinking: false },
      ...(tools.length > 0
        ? {
            tools,
            tool_choice: mode === "none" ? "none" : "auto",
            parallel_tool_calls: false,
          }
        : {}),
    };
  }

  private async generate(
    turns: QwenMessage[],
    options: GenerateOptions = {},
  ): Promise<QwenGenerated> {
    const { drawingTool, linkTool, chatTool, memoryTool } = this.options;
    const { tools: mode = "use", isLong = false } = options;
    const mayCall = mode === "use";
    const startedAt = Date.now();
    const data = await postToQwen<QwenResponse>(
      this.options,
      this.buildBody([...this.options.opening, ...turns], options),
    ).finally(() => this.options.onModelTime?.(Date.now() - startedAt));
    // Без инструментов начало другое, по нему о кеше не судим
    if (mode !== "none") {
      this.noticeColdOpening(data);
    }
    const [choice] = data.choices ?? [];
    const content = choice?.message?.content ?? "";
    const calls = choice?.message?.tool_calls ?? [];
    const callAt = content.indexOf("<tool_call");
    // Вызов, не влезший в предел, сервер может выбросить целиком: ни текста, ни вызова
    const isCutCall = !content.trim() && choice?.finish_reason === "length";
    // Вызов инструмента обычным текстом: в чате ему не место. Если инструментов и не было,
    // годится то, что модель сказала до него
    const said =
      mode === "none" && callAt >= 0 ? content.slice(0, callAt) : content;
    const drawing = mayCall ? parseDrawing(calls, drawingTool) : undefined;
    const link = mayCall ? parseLink(calls, linkTool) : undefined;
    const chat = mayCall ? parseChatWish(calls, chatTool) : undefined;
    // Одно дело за раз: заодно с рисунком или чтением память не трогаем
    const memory =
      mayCall && !(drawing ?? link ?? chat)
        ? parseMemory(
            // Вызов пришёл обычным текстом: выполнить нельзя, но и слова «запомнил» не годятся
            callAt >= 0 &&
              memoryTool &&
              content.includes(memoryTool.function.name)
              ? [
                  {
                    function: { name: memoryTool.function.name, arguments: "" },
                  },
                ]
              : calls,
            memoryTool,
          )
        : undefined;
    return {
      text: said.includes("<tool_call")
        ? ""
        : this.options.trim(said, choice?.finish_reason, isLong),
      drawing,
      link,
      chat,
      memory: memory && {
        ...memory,
        reply: this.options.trim(memory.reply),
      },
      calledTool: calls.length > 0 || callAt >= 0 || isCutCall,
      data,
    };
  }

  private remember(
    { chatId, messageId }: QwenRequest,
    clearedAt: number | undefined,
    memory: SeenMemory,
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
      memory,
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
