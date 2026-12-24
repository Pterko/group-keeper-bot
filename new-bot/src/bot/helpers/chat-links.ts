import type { Message } from "grammy/types";

export type MessageWithLinks = Pick<
  Message,
  "text" | "caption" | "entities" | "caption_entities"
>;

const MAX_LINK_LENGTH = 2048;

function withScheme(link: string): string {
  return /^https?:\/\//i.test(link) ? link : `https://${link}`;
}

// Все ссылки сообщения, в том числе спрятанные под словами
export function linksOf(message?: MessageWithLinks): string[] {
  if (!message) {
    return [];
  }
  const text = message.text ?? message.caption ?? "";
  return (message.entities ?? message.caption_entities ?? [])
    .map((entity) => {
      if (entity.type === "text_link") {
        return entity.url;
      }
      return entity.type === "url"
        ? text.slice(entity.offset, entity.offset + entity.length)
        : "";
    })
    .filter((link) => link && link.length <= MAX_LINK_LENGTH)
    .map((link) => withScheme(link));
}

// Ссылки, которых в самом тексте не видно
export function hiddenLinksOf(message: MessageWithLinks): string[] {
  const text = message.text ?? message.caption ?? "";
  return linksOf(message).filter(
    (link) => !text.includes(link.replace(/^https?:\/\//i, "")),
  );
}

function canonical(link: string): string | undefined {
  try {
    const url = new URL(
      withScheme(link.trim().replaceAll("&amp;", "&").replaceAll(/^<|>$/g, "")),
    );
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

// Открываем только то, что люди прислали в чат. Адрес, который модель придумала или
// дополнила сама, мог бы унести переписку на чужой сайт.
// Модель ошиблась в букве, а ссылка в вопросе одна: речь о ней.
export function pickLink(
  wanted: string,
  known: string[],
  inQuestion: string[],
): string | undefined {
  const target = canonical(wanted);
  const exact =
    target && known.filter((link) => canonical(link) === target).pop();
  return exact || (inQuestion.length === 1 ? inQuestion[0] : undefined);
}
