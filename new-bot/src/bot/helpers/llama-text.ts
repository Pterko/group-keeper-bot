import type { Message } from "@grammyjs/types";

function removeLastUncompletedSentence(text: string): string {
  const sentences = text.match(/[^\n!.?]+[\n!.?]+/g) || [];
  const lastCompletedSentenceIndex = sentences.length - 1;

  if (lastCompletedSentenceIndex < 0) {
    return "";
  }

  const lastSentence = sentences[lastCompletedSentenceIndex];
  const lastSentenceStartPosition = text.lastIndexOf(lastSentence);

  return text.slice(0, lastSentenceStartPosition + lastSentence.length);
}

export function trimAnswer(
  answer: string,
  doneReason: string | undefined,
  maxLength: number,
): string {
  let final = answer.trim();
  // При обрыве по лимиту токенов последнее предложение почти наверняка не закончено.
  if (doneReason === "length") {
    final = (removeLastUncompletedSentence(final) || final).trim();
  }
  if (final.length > maxLength) {
    // Не оставляем половину эмодзи на месте разреза
    const sliced = final.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
    final = (removeLastUncompletedSentence(sliced) || sliced).trim();
  }
  return final;
}

// Какие сообщения чата дописать в диалог с моделью: после прошлого вопроса и до нынешнего.
// Свои ответы бота в начатом диалоге уже есть. afterId 0 значит «диалога ещё нет».
export function isNewForDialog(
  message: { id: number; isOwn: boolean },
  { afterId, beforeId }: { afterId: number; beforeId: number },
): boolean {
  if (message.id >= beforeId) {
    return false;
  }
  return afterId === 0 || (message.id > afterId && !message.isOwn);
}

// Пользователь может написать </chat_history> или подделать <target_message> —
// экранируем весь пользовательский текст перед вставкой в промпт.
export function escapePromptText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// В истории одна строка — одно сообщение. С переносом внутри текста можно было бы
// дописать строку от чужого имени
export function escapeLine(text: string): string {
  return escapePromptText(
    text.replaceAll(/\s*[\n\v\f\r\u0085\u2028\u2029]\s*/g, " "),
  );
}

export function formatNow(when: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone,
  }).format(when);
}

// История бывает за несколько дней, поэтому время с датой
export function formatTime(when: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(when);
}

// Просьба забыть разговор. Старше неё бот в новый диалог ничего не берёт
export const FORGET_COMMAND = /^\/clear_chat_context(?:@\w+)?(?:\s|$)/;

const MAX_REPLIED_LENGTH = 1500;
const MAX_LINE_LENGTH = 500;

function cut(text: string, maxLength = MAX_REPLIED_LENGTH): string {
  return text.length > maxLength
    ? `${text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "")}…`
    : text;
}

export type ChatDocument = {
  createdAt?: Date;
  message: {
    message_id?: number;
    text?: string;
    caption?: string;
    photo?: unknown[];
    from?: { first_name?: string; last_name?: string };
  };
};

// Сообщение одной короткой строкой: для конспектов и пересказа
export function shortLine(
  { createdAt, message }: ChatDocument,
  timeZone: string,
): string {
  const { from, photo } = message;
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(" ");
  const text = [photo ? "[фото]" : "", message.text ?? message.caption ?? ""]
    .filter(Boolean)
    .join(" ");
  const time = createdAt ? `[${formatTime(createdAt, timeZone)}] ` : "";
  return `${time}${escapeLine(name) || "Аноним"}: ${escapeLine(cut(text, MAX_LINE_LENGTH))}`;
}

const CONTENT_NAMES = {
  photo: "фото",
  sticker: "стикер",
  voice: "голосовое",
  video: "видео",
  video_note: "видеокружок",
  animation: "гифка",
  audio: "аудио",
  document: "файл",
  poll: "опрос",
} as const;

// Сообщение, на которое ответил автор вопроса, и кусок, который он в нём выделил
export function describeReplied(message: Message, botId: number): string {
  const replied = message.reply_to_message;
  // В чате с темами «ответом» на её начало считается любое сообщение темы
  if (
    !replied ||
    (message.is_topic_message &&
      replied.message_id === message.message_thread_id)
  ) {
    return "";
  }
  const { from, sender_chat: channel } = replied;
  const name =
    escapeLine(
      (channel && "title" in channel && channel.title) ||
        [from?.first_name, from?.last_name].filter(Boolean).join(" "),
    ) || "Аноним";
  const kind = Object.entries(CONTENT_NAMES).find(([key]) => key in replied);
  const text = [
    kind ? `[${kind[1]}]` : "",
    escapePromptText(cut(replied.text ?? replied.caption ?? "")),
  ]
    .filter(Boolean)
    .join(" ");
  const quote = message.quote?.is_manual ? message.quote.text : "";
  return [
    "<replied_message>",
    `Автор: ${from?.id === botId ? "ты сам" : name}`,
    ...(quote ? [`Автор вопроса выделил: ${escapeLine(cut(quote))}`] : []),
    `Текст: ${text || "[без текста]"}`,
    "</replied_message>",
  ].join("\n");
}
