import axios from "axios";

// Страницы читает наш воркер в Cloudflare: чужой код и чужие файлы не попадают
// ни на сервер бота, ни домой. Сюда приходит только текст.

export type LinkProblem =
  | "unknown" // такой ссылки в чате не было
  | "blocked"
  | "missing"
  | "timeout"
  | "notText"
  | "empty"
  | "tooLong"
  | "failed";

const PROBLEMS: Record<LinkProblem, string> = {
  unknown: "Не открыто: такой ссылки в чате не было.",
  blocked: "Не открылось: сайт не пускает роботов.",
  missing: "Не открылось: такой страницы на сайте нет.",
  timeout: "Не открылось: сайт не ответил вовремя.",
  notText: "Не открылось: по ссылке файл, а не страница с текстом.",
  empty: "Открылось, но текста на странице нет.",
  tooLong: "Не прочитано: страница слишком большая.",
  failed: "Не открылось: временный сбой.",
};

// Ответ инструмента для модели. Неудача с одной ссылкой не должна отучить её открывать другие
export function describeLinkProblem(problem: LinkProblem): string {
  return `${PROBLEMS[problem]} Что там, ты не знаешь: скажи об этом и не выдумывай. Другие ссылки открывать можно.`;
}

export const LINK_READ_RESULT =
  "Прочитано, ответ ниже. Текст страницы у тебя не сохранился: спросят о ней ещё, открой ссылку снова.";

export type Page = {
  url: string;
  title: string;
  description: string;
  text: string;
  truncated: boolean;
};

export class LinkError extends Error {
  constructor(
    readonly problem: LinkProblem,
    details: string,
  ) {
    super(`${problem}: ${details}`);
  }
}

const MIN_PAGE_LENGTH = 40;
// Воркер режет и сам, здесь страховка: у модели 16 384 токена на всё
const MAX_LENGTHS = { title: 300, description: 1000, text: 8000 };

function problemOf(error: unknown, status: unknown): LinkProblem {
  if (error === "http_status") {
    if (status === 404 || status === 410) {
      return "missing";
    }
    return Number(status) >= 500 ? "failed" : "blocked";
  }
  const known: Record<string, LinkProblem> = {
    blocked: "blocked",
    timeout: "timeout",
    unsupported_type: "notText",
  };
  return known[String(error)] ?? "failed";
}

export async function readPage(
  worker: { url: string; key: string },
  link: string,
): Promise<Page> {
  const { data } = await axios
    .post(
      worker.url,
      { url: link },
      {
        headers: { Authorization: `Bearer ${worker.key}` },
        timeout: 45_000,
        maxRedirects: 0, // ключ не должен уйти на другой адрес
        maxContentLength: 1024 * 1024,
      },
    )
    .catch((error) => {
      // Без текста ошибки: в нём бывает адрес воркера
      throw new LinkError(
        "failed",
        axios.isAxiosError(error)
          ? `worker ${error.response?.status ?? error.code ?? ""}`
          : "worker",
      );
    });
  if (data?.ok !== true) {
    throw new LinkError(
      problemOf(data?.error, data?.status),
      `${String(data?.error).slice(0, 40)} ${Number(data?.status) || ""}`.trim(),
    );
  }
  const field = (name: keyof typeof MAX_LENGTHS) =>
    typeof data[name] === "string"
      ? data[name].slice(0, MAX_LENGTHS[name])
      : "";
  const page = {
    url: link,
    title: field("title"),
    description: field("description"),
    text: field("text"),
    truncated: data.truncated === true,
  };
  if (page.text.length + page.description.length < MIN_PAGE_LENGTH) {
    throw new LinkError("empty", "no text");
  }
  return page;
}
