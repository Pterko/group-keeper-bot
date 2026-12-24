import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import axios from "axios";
import { v4 as uuidv4 } from "uuid";

const tmpDir = path.join(os.tmpdir(), 'yt-dlp-temp');

async function ensureTempDir() {
  try {
    await fsPromises.rm(tmpDir, { recursive: true, force: true });
    await fsPromises.mkdir(tmpDir, { recursive: true });
  } catch (error) {
    console.error("Error preparing temp directory:", error);
    throw error;
  }
}

interface DownloadOptions {
  timeout?: number;
  fileExtension?: string;
}

async function downloadFile(url: string, options: DownloadOptions = {}): Promise<string> {
  const { timeout = 120_000, fileExtension = 'mp4' } = options;

  const fileName = `${Date.now()}-${uuidv4()}.${fileExtension}`;
  const filePath = path.join(tmpDir, fileName);
  // Предел на всё скачивание вместе с ожиданием ответа
  const signal = AbortSignal.timeout(timeout);

  try {
    const response = await axios.get(url, {
      responseType: 'stream',
      timeout: timeout,
      signal,
    });
    await pipeline(response.data, fs.createWriteStream(filePath), { signal });
    return filePath;
  } catch (error) {
    console.error("Error downloading file:", error instanceof Error ? error.message : error);
    await fsPromises.rm(filePath, { force: true });
    throw error;
  }
}

export default downloadFile;