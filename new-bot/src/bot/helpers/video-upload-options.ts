import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { InputFile } from "grammy";

const run = promisify(execFile);

const TOOL_LIMITS = { timeout: 15_000, killSignal: "SIGKILL" } as const;
// Telegram limits for a video thumbnail
const THUMBNAIL_MAX_SIDE = 320;
const THUMBNAIL_MAX_BYTES = 200_000;

export interface VideoUploadOptions {
  supports_streaming: true;
  width?: number;
  height?: number;
  duration?: number;
  thumbnail?: InputFile;
}

interface Dependencies {
  ffmpegPath: string;
  ffprobePath: string;
  logger: { warn: (msg: Record<string, unknown>) => void };
}

interface ProbeResult {
  streams?: Array<{
    width?: number;
    height?: number;
    side_data_list?: Array<{ rotation?: number }>;
  }>;
  format?: { duration?: string };
}

async function probe(filePath: string, ffprobePath: string) {
  const { stdout } = await run(
    ffprobePath,
    [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height:stream_side_data=rotation:format=duration",
      "-of", "json",
      filePath,
    ],
    TOOL_LIMITS,
  );
  const { streams, format } = JSON.parse(stdout) as ProbeResult;
  const stream = streams?.[0];
  const seconds = Number(format?.duration);
  if (!stream?.width || !stream.height || !(seconds > 0)) {
    throw new Error("ffprobe found no video size or duration");
  }
  const rotation = stream.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? 0;
  const isSideways = Math.abs(rotation) % 180 === 90;
  return {
    width: isSideways ? stream.height : stream.width,
    height: isSideways ? stream.width : stream.height,
    seconds,
  };
}

async function grabFrame(filePath: string, second: number, ffmpegPath: string): Promise<Buffer> {
  const { stdout } = await run(
    ffmpegPath,
    [
      "-v", "error",
      "-ss", String(second),
      "-i", filePath,
      "-frames:v", "1",
      "-vf", `scale=${THUMBNAIL_MAX_SIDE}:${THUMBNAIL_MAX_SIDE}:force_original_aspect_ratio=decrease`,
      "-q:v", "4",
      "-f", "image2pipe",
      "-c:v", "mjpeg",
      "pipe:1",
    ],
    { ...TOOL_LIMITS, encoding: "buffer" },
  );
  return stdout;
}

async function makeThumbnail(filePath: string, seconds: number, ffmpegPath: string): Promise<InputFile> {
  // The very first frame is often black, but a still picture with music has no other one
  // (depending on its version, ffmpeg then fails or prints nothing)
  let frame = await grabFrame(filePath, Math.min(1, seconds / 2), ffmpegPath).catch(() => Buffer.alloc(0));
  if (frame.length === 0) {
    frame = await grabFrame(filePath, 0, ffmpegPath);
  }
  if (frame.length === 0 || frame.length >= THUMBNAIL_MAX_BYTES) {
    throw new Error(`ffmpeg produced an unusable thumbnail of ${frame.length} bytes`);
  }
  return new InputFile(frame, "thumbnail.jpg");
}

// Telegram does not always read these from an uploaded file: a large video
// then shows up as a black square with 00:00. The video must be sent anyway,
// so any failure here only leaves out the data that could not be collected
export async function getVideoUploadOptions(
  filePath: string,
  { ffmpegPath, ffprobePath, logger }: Dependencies,
): Promise<VideoUploadOptions> {
  const options: VideoUploadOptions = { supports_streaming: true };
  try {
    const { width, height, seconds } = await probe(filePath, ffprobePath);
    Object.assign(options, { width, height, duration: Math.max(1, Math.round(seconds)) });
    options.thumbnail = await makeThumbnail(filePath, seconds, ffmpegPath);
  } catch (error) {
    logger.warn({ msg: "Could not collect video upload options", filePath, error: String(error) });
  }
  return options;
}
