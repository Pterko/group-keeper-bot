import axios from "axios";
import { createCanvas, loadImage } from "canvas";
import type { PICTURE_LIMITS } from "./picture-quota.js";

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";

export type DrawingProblem =
  | keyof typeof PICTURE_LIMITS
  | "edits"
  | "noPhoto"
  | "refused"
  | "failed";

export const DRAWING_PROBLEM_TEXTS: Record<DrawingProblem, string> = {
  person:
    "Тебе на сегодня хватит, лимит картинок исчерпан. Завтра нарисую ещё.",
  chat: "На этот чат краски сегодня кончились. Приходите завтра.",
  bot: "Краски на сегодня всё, завтра новые привезут.",
  edits: "Правок фото на сегодня хватит, продолжим завтра.",
  noPhoto: "А какое фото править? Ответь на него и скажи, что сделать.",
  refused: "Такое рисовать не буду, придумай что-нибудь другое.",
  failed: "Кисточка сломалась. Попробуй чуть позже.",
};

// То же самое для модели. Отказ одному не должен научить её отказывать всем
export const DRAWING_PROBLEM_RESULTS: Record<DrawingProblem, string> = {
  person:
    "Не нарисовано: у этого автора кончился личный лимит на сегодня, у остальных он свой. На новую просьбу снова вызывай инструмент.",
  chat: "Не нарисовано: лимит чата на сегодня. На новую просьбу снова вызывай инструмент, он сам проверит лимит.",
  bot: "Не нарисовано: общий лимит на сегодня. На новую просьбу снова вызывай инструмент, он сам проверит лимит.",
  edits:
    "Не нарисовано: кончился лимит на правку фото на сегодня, у другого автора он может ещё быть. Новые картинки считаются отдельно. На новую просьбу снова вызывай инструмент, он сам проверит лимит.",
  noPhoto: "Не нарисовано: непонятно, какое фото менять.",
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

// Cloudflare принимает фото только меньше 512x512
const MAX_SOURCE_SIDE = 500;
const PICTURE_PIXELS = 1024 * 1024;

// Все не больше мегапикселя: сверх него Cloudflare берёт больше
const PICTURE_SIZES = new Map([
  ["portrait", [832, 1248]],
  ["landscape", [1248, 832]],
]);
const SQUARE = [1024, 1024];

// Уменьшает фото и подбирает размер результата с теми же пропорциями
export async function preparePhoto(dataUrl: string) {
  const image = await loadImage(
    Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"),
  );
  const shrink = Math.min(
    1,
    MAX_SOURCE_SIDE / Math.max(image.width, image.height),
  );
  const canvas = createCanvas(
    Math.max(1, Math.round(image.width * shrink)),
    Math.max(1, Math.round(image.height * shrink)),
  );
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);

  const ratio = Math.min(3, Math.max(1 / 3, image.width / image.height));
  const side = (length: number) => Math.round(length / 16) * 16;
  return {
    jpeg: canvas.toBuffer("image/jpeg", { quality: 0.95 }),
    width: side(Math.sqrt(PICTURE_PIXELS * ratio)),
    height: side(Math.sqrt(PICTURE_PIXELS / ratio)),
  };
}

export type Account = { accountId: string; token: string };

// Фильтр Cloudflare смотрит и на готовую картинку и порой бракует безобидную. Рисуем ещё
// раз, прямо попросив приличную. Просьбу, которую он не принял сразу, не повторяем
const DECENT =
  "Everyone is fully dressed in ordinary clothes. Wholesome, family-friendly picture, nothing suggestive.";

export async function drawPicture(
  account: Account,
  description: string,
  format: string,
  sourcePhoto?: string,
): Promise<Buffer> {
  try {
    return await drawOnce(account, description, format, sourcePhoto);
  } catch (error) {
    const isOutputFlagged =
      error instanceof DrawingError &&
      error.problem === "refused" &&
      /output has been flagged/i.test(error.message);
    if (!isOutputFlagged || sourcePhoto) {
      throw error;
    }
    return drawOnce(account, `${description}\n${DECENT}`, format);
  }
}

async function drawOnce(
  { accountId, token }: Account,
  description: string,
  format: string,
  sourcePhoto?: string,
): Promise<Buffer> {
  // Модель принимает только multipart, даже без картинок на входе
  const form = new FormData();
  if (sourcePhoto) {
    const { jpeg, width, height } = await preparePhoto(sourcePhoto);
    form.append(
      "prompt",
      `${description}\nKeep everything else in the photo unchanged: same person, face, pose, background and framing.`,
    );
    form.append("width", String(width));
    form.append("height", String(height));
    form.append(
      "input_image_0",
      new Blob([jpeg], { type: "image/jpeg" }),
      "photo.jpg",
    );
  } else {
    const [width, height] = PICTURE_SIZES.get(format) ?? SQUARE;
    form.append("prompt", description);
    form.append("width", String(width));
    form.append("height", String(height));
  }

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
      const answer = axios.isAxiosError(error) ? error.response : undefined;
      const details = (answer?.data?.errors ?? [])
        .map(
          (item: { code?: number; message?: string }) =>
            `${item?.code}: ${item?.message}`,
        )
        .join("; ")
        .slice(0, 200);
      let problem: DrawingProblem = "failed";
      if (answer?.status === 429) {
        // На бесплатном плане это суточный лимит. Новую картинку сюда приводит только сбой
        // дома, в следующий раз она может нарисоваться там
        problem = sourcePhoto ? "edits" : "failed";
      } else if (
        /nsfw|flagged|safety|sensitive|moderat|policy/i.test(details)
      ) {
        problem = "refused";
      }
      throw new DrawingError(
        problem,
        `HTTP ${answer?.status ?? 0}, ${details}`,
      );
    });

  const image = response.data?.result?.image;
  if (!image) {
    throw new DrawingError("failed", "no image in the answer");
  }
  return Buffer.from(image, "base64");
}
