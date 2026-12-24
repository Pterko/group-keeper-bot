import axios from "axios";

type PhotoSize = {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
};

export type ChatPhoto = { fileId: string; id: string };

type StoredMessage = {
  message_id?: number;
  date?: number;
  media_group_id?: string;
  photo?: PhotoSize[];
};

// На 1280 px модель верно отвечала в 27 случаях из 30, на 640 px в 23
const MAX_SIDE = 1280;
// Каждое фото модель разбирает несколько секунд и помнит как длинный текст
export const MAX_PHOTOS = 4;
const QUESTION_AFTER_PHOTO_SECONDS = 5 * 60;

// Telegram хранит несколько размеров одного фото, берём самый большой из подходящих
export function pickPhoto(sizes?: PhotoSize[]): ChatPhoto | undefined {
  if (!sizes?.length) {
    return undefined;
  }
  const bySide = [...sizes].sort(
    (a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height),
  );
  const fitting = bySide.filter(
    ({ width, height }) => Math.max(width, height) <= MAX_SIDE,
  );
  const best = fitting.pop() ?? bySide[0];
  return { fileId: best.file_id, id: best.file_unique_id };
}

// Фото, присланные подряд прямо перед вопросом: «что тут на картинке?».
// messages идут от новых к старым, как их отдаёт база
export function photosBefore(
  messages: StoredMessage[],
  question: { id: number; date: number },
): ChatPhoto[] {
  const photos: ChatPhoto[] = [];
  const earlier = messages
    .filter(({ message_id: id }) => id !== undefined && id < question.id)
    .sort((a, b) => (b.message_id ?? 0) - (a.message_id ?? 0));
  for (const message of earlier) {
    const photo = pickPhoto(message.photo);
    const isRecent =
      question.date - (message.date ?? 0) <= QUESTION_AFTER_PHOTO_SECONDS;
    if (!photo || !isRecent || photos.length === MAX_PHOTOS) {
      break;
    }
    photos.unshift(photo);
  }
  return photos;
}

// Альбом приходит отдельными сообщениями, подпись есть только у одного из них
export function photosOfAlbum(
  messages: StoredMessage[],
  question: StoredMessage,
): ChatPhoto[] {
  const album = messages.filter(
    ({ message_id: id, media_group_id: group }) =>
      group === question.media_group_id && id !== question.message_id,
  );
  return [question, ...album]
    .sort((a, b) => (a.message_id ?? 0) - (b.message_id ?? 0))
    .map(({ photo }) => pickPhoto(photo))
    .filter((photo): photo is ChatPhoto => photo !== undefined)
    .slice(0, MAX_PHOTOS);
}

export async function downloadPhoto(
  token: string,
  filePath: string,
): Promise<string> {
  const { data } = await axios.get<ArrayBuffer>(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
    {
      responseType: "arraybuffer",
      timeout: 20_000,
      maxRedirects: 0,
      maxContentLength: 1024 * 1024, // шлюз перед моделью принимает не больше 8 МБ на весь диалог
    },
  );
  return `data:image/jpeg;base64,${Buffer.from(data).toString("base64")}`;
}
