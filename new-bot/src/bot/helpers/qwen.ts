import axios from "axios";

// Ответчик на Qwen4 через llama-server (формат OpenAI). Модель стоит дома, перед ней
// шлюз с ключом. Здесь нет ни Telegram, ни базы, поэтому всё проверяется тестами.

export type QwenMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type QwenResponse = {
  model?: string;
  choices?: { message?: { content?: string }; finish_reason?: string }[];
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
  trim: (answer: string, finishReason?: string) => string;
};

export type QwenRequest = {
  chatId: number;
  messageId: number;
  // Текст, на который отвечаем, как его написал человек
  question: string;
  // Реплика для модели: сообщения чата после afterId и сам вопрос. 0 значит «диалога ещё нет»
  buildTurn: (afterId: number) => Promise<string>;
};

export type QwenAnswer = {
  text: string;
  finishReason?: string;
  model?: string;
  foreignWords: string[];
  retried: boolean;
  cachedTokens: number;
  promptTokens: number;
  promptTps: number;
  completionTokens: number;
  generationTps: number;
  // Вызвать, когда ответ отправлен в чат: дописывает его в диалог
  remember: (sentText: string) => void;
};

type Dialog = {
  turns: QwenMessage[]; // всегда парами: реплика чата, ответ бота
  lastMessageId: number;
  usedAt: number;
  otherLanguage: boolean; // последний вопрос просил другой язык
};

// У модели 16 384 токена на всё. Дошли до предела: старая половина отбрасывается разом,
// иначе начало диалога менялось бы на каждом ответе и модель перечитывала бы его целиком.
export const MAX_DIALOG_TOKENS = 8000;
const DIALOG_IDLE_MS = 6 * 60 * 60 * 1000;
const MAX_DIALOGS = 200;
const MAX_ANSWER_TOKENS = 400;

// Только кириллица, цифры, знаки и эмодзи
const RUSSIAN_ONLY_GRAMMAR = String.raw`root ::= [\n -@\u005B-\u0060{-~\u00A0-\u00BF\u0400-\u04FF\u2000-\u27BF\u2B00-\u2BFF\uFE0F\U0001F000-\U0001FAFF]+`;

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

function isRejected(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 400;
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
    try {
      return await this.answer(request, dialog);
    } catch (error) {
      // Сервер не принял запрос, скорее всего диалог не влез: начинаем его заново
      if (!dialog || !isRejected(error)) {
        throw error;
      }
      this.dialogs.delete(request.chatId);
      return this.answer(request);
    }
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
  ): Promise<QwenAnswer> {
    const turn = await request.buildTurn(dialog?.lastMessageId ?? 0);
    const turns: QwenMessage[] = [
      ...(dialog?.turns ?? []),
      { role: "user", content: turn },
    ];

    let response = await this.generate(turns);
    const chatText = turns
      .filter(({ role }) => role === "user")
      .map(({ content }) => content)
      .join("\n");
    // «А теперь про собаку» после «переведи на английский» тоже про другой язык
    const otherLanguage = wantsOtherLanguage(request.question);
    const foreignWords =
      otherLanguage || dialog?.otherLanguage
        ? []
        : findForeignWords(response.text, chatText);
    let retried = false;
    if (foreignWords.length > 0) {
      // Повтор не удался: лучше ответ с чужим словом, чем никакого
      const second = await this.generate(turns, RUSSIAN_ONLY_GRAMMAR).catch(
        () => {},
      );
      if (second?.text) {
        response = second;
        retried = true;
      }
    }

    const { data, text } = response;
    return {
      text,
      finishReason: data.choices?.[0]?.finish_reason,
      model: data.model,
      foreignWords,
      retried,
      cachedTokens: data.timings?.cache_n ?? 0,
      promptTokens: data.timings?.prompt_n ?? 0,
      promptTps: data.timings?.prompt_per_second ?? 0,
      completionTokens: data.timings?.predicted_n ?? 0,
      generationTps: data.timings?.predicted_per_second ?? 0,
      remember: (sentText) =>
        this.remember(
          request,
          [...turns, { role: "assistant", content: sentText }],
          data.usage?.total_tokens ?? 0,
          otherLanguage,
        ),
    };
  }

  private async generate(
    turns: QwenMessage[],
    grammar?: string,
  ): Promise<{ text: string; data: QwenResponse }> {
    const { data } = await axios.post<QwenResponse>(
      new URL("/v1/chat/completions", this.options.url).href,
      {
        messages: [...this.options.opening, ...turns],
        stream: false,
        cache_prompt: true,
        max_tokens: MAX_ANSWER_TOKENS,
        temperature: 0.45,
        top_k: 20,
        top_p: 0.85,
        min_p: 0.01,
        repeat_penalty: 1.05,
        chat_template_kwargs: { enable_thinking: false },
        ...(grammar ? { grammar } : {}),
      },
      {
        headers: { Authorization: `Bearer ${this.options.key}` },
        timeout: 180_000,
        maxRedirects: 0, // ключ не должен уйти на другой адрес
        maxContentLength: 1024 * 1024,
      },
    );
    const [choice] = data.choices ?? [];
    return {
      text: this.options.trim(
        choice?.message?.content ?? "",
        choice?.finish_reason,
      ),
      data,
    };
  }

  private remember(
    { chatId, messageId }: QwenRequest,
    turns: QwenMessage[],
    tokens: number,
    otherLanguage: boolean,
  ): void {
    // Два вопроса подряд могут встать в очередь не по порядку, назад не возвращаемся
    const lastMessageId = Math.max(
      messageId,
      this.dialogs.get(chatId)?.lastMessageId ?? 0,
    );
    // Предел перейдён: оставляем вторую половину, целыми парами
    const pairs = turns.length / 2;
    const kept =
      tokens > MAX_DIALOG_TOKENS
        ? turns.slice(Math.ceil(pairs / 2) * 2)
        : turns;

    this.dialogs.delete(chatId); // самый свежий чат всегда в конце списка
    if (kept.length > 0) {
      this.dialogs.set(chatId, {
        turns: kept,
        lastMessageId,
        usedAt: this.now(),
        otherLanguage,
      });
    }
    if (this.dialogs.size > MAX_DIALOGS) {
      const [oldest] = this.dialogs.keys();
      this.dialogs.delete(oldest);
    }
  }
}
