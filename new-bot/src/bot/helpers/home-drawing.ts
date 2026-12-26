import axios from "axios";
import { createCanvas, loadImage } from "canvas";
import { type Account, drawPicture } from "./drawing.js";
import type { QwenServer } from "./qwen-server.js";

// Новые картинки рисует Krea дома, за тем же шлюзом, что и модель. Фото она не правит

// Служба сама сдаётся раньше. Пока рисуем, остальные вопросы к боту ждут
const TIMEOUT_MS = 60_000;
const MAX_SIDE = 2048;

// Огромная картинка заняла бы всю память ещё при чтении, поэтому размер смотрим заранее
function isUsualPng(file: Buffer): boolean {
  return (
    file.length > 24 &&
    file.readUInt32BE(0) === 0x89_50_4e_47 &&
    file.readUInt32BE(16) <= MAX_SIDE &&
    file.readUInt32BE(20) <= MAX_SIDE
  );
}

export async function drawAtHome(
  { url, key, agent }: QwenServer,
  description: string,
  format: string,
): Promise<Buffer> {
  const response = await axios.post<ArrayBuffer>(
    new URL("/v1/draw", url).href,
    {
      description,
      format: ["portrait", "landscape"].includes(format) ? format : "square",
    },
    {
      headers: { Authorization: `Bearer ${key}` },
      httpsAgent: agent,
      proxy: false,
      maxRedirects: 0,
      maxContentLength: 16 * 1024 * 1024,
      responseType: "arraybuffer",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  // Приходит PNG больше мегабайта, а картинка потом ездит к модели с каждым вопросом
  const file = Buffer.from(response.data);
  if (!isUsualPng(file)) {
    throw new Error("not a usual picture");
  }
  const image = await loadImage(file);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas.toBuffer("image/jpeg", { quality: 0.92 });
}

// Дома не вышло по любой причине: рисует Cloudflare
export async function drawNewPicture(
  home: QwenServer | undefined,
  account: Account,
  description: string,
  format: string,
  onHomeFailure: (reason: string) => void,
): Promise<Buffer> {
  if (home) {
    try {
      return await drawAtHome(home, description, format);
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : 0;
      onHomeFailure(
        status
          ? `HTTP ${status}`
          : (error as { code?: string }).code ?? "no picture",
      );
    }
  }
  return drawPicture(account, description, format);
}
