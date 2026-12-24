import axios from "axios";

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";

// Бесплатно выходит около 95 картинок в сутки на весь аккаунт Cloudflare
export const PICTURE_LIMITS = { person: 10, chat: 30, bot: 80 };

export type DrawingProblem = keyof typeof PICTURE_LIMITS | "refused" | "failed";

export const DRAWING_PROBLEM_TEXTS: Record<DrawingProblem, string> = {
  person:
    "Тебе на сегодня хватит, лимит картинок исчерпан. Завтра нарисую ещё.",
  chat: "На этот чат краски сегодня кончились. Приходите завтра.",
  bot: "Краски на сегодня всё, завтра новые привезут.",
  refused: "Такое рисовать не буду, придумай что-нибудь другое.",
  failed: "Кисточка сломалась. Попробуй чуть позже.",
};

// То же самое для модели. Отказ одному не должен научить её отказывать всем
export const DRAWING_PROBLEM_RESULTS: Record<DrawingProblem, string> = {
  person:
    "Не нарисовано: у этого автора кончился личный лимит на сегодня, у остальных он свой. На новую просьбу снова вызывай инструмент.",
  chat: "Не нарисовано: лимит чата на сегодня. На новую просьбу снова вызывай инструмент, он сам проверит лимит.",
  bot: "Не нарисовано: общий лимит на сегодня. На новую просьбу снова вызывай инструмент, он сам проверит лимит.",
  refused:
    "Не нарисовано: описание не прошло проверку. Другие картинки рисовать можно.",
  failed:
    "Не нарисовано: временный сбой. На новую просьбу снова вызывай инструмент.",
};

export class DrawingError extends Error {
  constructor(
    readonly problem: DrawingProblem,
    details: string,
  ) {
    super(`${problem}: ${details}`);
  }
}

export async function drawPicture(
  { accountId, token }: { accountId: string; token: string },
  description: string,
): Promise<Buffer> {
  // Модель принимает только multipart, даже без картинок на входе
  const form = new FormData();
  form.append("prompt", description);
  form.append("width", "1024");
  form.append("height", "1024");

  const response = await axios
    .post<{ result?: { image?: string } }>(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
      form,
      {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 60_000,
        maxRedirects: 0,
        maxContentLength: 20 * 1024 * 1024,
      },
    )
    .catch((error) => {
      const status = axios.isAxiosError(error) ? error.response?.status : 0;
      const codes = axios.isAxiosError(error)
        ? (error.response?.data?.errors ?? []).map(
            (item: { code?: number }) => item?.code,
          )
        : [];
      // 429 на бесплатном плане: суточный лимит. 400: описание не прошло фильтр
      const problem =
        status === 429 ? "bot" : status === 400 ? "refused" : "failed";
      throw new DrawingError(
        problem,
        `HTTP ${status ?? 0}, ${codes.join(",")}`,
      );
    });

  const image = response.data?.result?.image;
  if (!image) {
    throw new DrawingError("failed", "no image in the answer");
  }
  return Buffer.from(image, "base64");
}
