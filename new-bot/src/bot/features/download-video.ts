import { URL } from 'node:url';
import newrelic from "newrelic";
import fs from 'node:fs/promises';
import { Composer, InputFile, InlineKeyboard, InlineQueryResultBuilder } from "grammy";
import { quietly } from "#root/bot/helpers/stray-errors.js";
import type { Context } from "#root/bot/context.js";
import { logHandle } from "#root/bot/helpers/logging.js";
import { extractYoutubeVideoId, fetchYoutubeVideoMetadata, fetchYoutubeVideoUrl } from "../helpers/youtube.js";
import axios from 'axios';
import { addReplyParam } from "@roziscoding/grammy-autoquote";
import { getVkVideoInfo, downloadVideo } from "../helpers/yt-dlp.js";
import downloadFile from '../helpers/download-file.js';
import { getVideoUploadOptions } from '../helpers/video-upload-options.js';
import { createLoadVidApiClient, LoadVidApiUnsupportedUrlError } from '../helpers/loadvidapi.js';
import { config } from '#root/config.js';
import { logger } from '#root/logger.js';
import { randomUUID } from 'node:crypto';
import { toError } from '../utils/error-prettier.js';
import chooseValidPath from '../utils/choose-valid-path.js';


// --- Placeholder constants (customize these as needed) ---
const PH_LOADING_VIDEO_URL = "https://magicxor.github.io/static/ytdl-inline-bot/loading_v2.mp4";
const PH_THUMBNAIL_URL = "https://magicxor.github.io/static/ytdl-inline-bot/loading_v1.jpg";
const PH_VIDEO_WIDTH = 1024;
const PH_VIDEO_HEIGHT = 576;
const PH_VIDEO_DURATION = 10;


const COBALT_API_URL = config.COBALT_API_URL;
const COBALT_PROXY_API_URL = config.COBALT_PROXIED_API_URL;
const FASTSAVER_API_TOKEN = config.FSA_TOKEN;

// loadvidapi is tried first for all supported services; the legacy chains
// (Cobalt / FastSaver / yt-dlp) below stay as fallbacks. No token — no loadvidapi
const loadVidApi = config.LOADVIDAPI_TOKEN
  ? createLoadVidApiClient({
      baseUrl: config.LOADVIDAPI_URL,
      token: config.LOADVIDAPI_TOKEN,
      logger,
    })
  : null;

const videoTools = {
  ffmpegPath: chooseValidPath(["/usr/bin/ffmpeg", config.FFMPEG_PATH]),
  ffprobePath: chooseValidPath(["/usr/bin/ffprobe", config.FFPROBE_PATH]),
  logger,
};

const composer = new Composer<Context>();
const feature = composer;

// Test Urls
// Youtube:
// https://youtube.com/shorts/TRutZetDUak?si=ze_mNABRzaD7LFKk
// https://www.youtube.com/watch?v=TRutZetDUak
// https://youtu.be/TRutZetDUak

// Instagram:
// https://www.instagram.com/reel/C8z8kMENNa6/?igsh=MXhzODk5b2VieW9zcA==
// https://www.instagram.com/share/reel/_smACWpcD
// https://www.instagram.com/share/_smACWpcD
// Difficult instagram videos
// https://www.instagram.com/reel/DFU0c-hsXc_/?igsh=cG5mYjJwZ2Via2Yy

// Twitter:
// https://x.com/Catshealdeprsn/status/1824921646181847112
// https://twitter.com/Catshealdeprsn/status/1824921646181847112

type SupportedVideoService = 'yt' | 'ig' | 'tw' | 'vk' | 'tt' | 'other';


function isSupportedVideoUrl(url: string): { supported: boolean; service?: SupportedVideoService } {
  try {
    const parsedUrl = new URL(url);
    const hostname = parsedUrl.hostname.replace(/^www\./, "");

    // Define supported hostnames
    const supportedServices = {
      "youtube.com": "yt",
      "youtu.be": "yt",
      "instagram.com": "ig",
      "twitter.com": "tw",
      "x.com": "tw",
      "vk.com": "vk",
      // TikTok is only reachable through loadvidapi, there is no legacy chain for it
      "tiktok.com": "tt",
      "vm.tiktok.com": "tt",
      "vt.tiktok.com": "tt"
    } as const;

    const service = supportedServices[hostname as keyof typeof supportedServices];
    
    return {
      supported: !!service,
      service: service || 'other'
    };
  } catch (error) {
    return { supported: false };
  }
}

// Helper function to resolve shorthand Instagram URLs
async function resolveInstagramShorthandUrl(url: string): Promise<string | null> {
  try {
    const response = await axios.get(url, { maxRedirects: 0, validateStatus: null });
    if (response.status === 301 || response.status === 302) {
      return response.headers.location || null;
    }
    return null;
  } catch (error) {
    console.error('Error resolving shorthand Instagram URL:', error);
    newrelic.noticeError(toError(error), { url });
    return null;
  }
}

// Helper to generate a caption for video replies
function generateVideoCaption(sourceUrl: string, service?: SupportedVideoService, customBackend?: string) {
  let caption = `<a href="${sourceUrl}">Source</a>`;
  if (service) {
    caption += ` | <b>Service:</b> ${service}`;
    if (customBackend) {
      caption += ` (${customBackend})`;
    }
  }
  caption += ``;
  return caption;
}

// Tries the loadvidapi resolver. Returns a direct link to the video on success,
// undefined when loadvidapi is disabled or failed — the caller then
// falls back to the legacy download chain
async function tryLoadVidApi(url: string, ctx: Context): Promise<string | undefined> {
  if (!loadVidApi) {
    return undefined;
  }
  try {
    const { resultUrl, job } = await loadVidApi.resolve(url);
    ctx.logger.debug(`loadvidapi resolved ${url} (job ${job.jobId}, service ${job.detectedService})`);
    return resultUrl;
  } catch (error) {
    if (error instanceof LoadVidApiUnsupportedUrlError) {
      ctx.logger.warn(`loadvidapi does not support URL ${url}, falling back`);
    } else {
      ctx.logger.warn(`loadvidapi failed for ${url}, falling back to legacy downloaders: ${error}`);
    }
    newrelic.incrementMetric("features/download-video/loadvidapi-fallback", 1);
    return undefined;
  }
}

interface VideoResult {
  success: boolean;
  videoFileUrl?: string;
  videoFilePath?: string;
  service?: SupportedVideoService;
  customBackend?: 'proxy' | 'FSA' | 'lvapi';
}

// Telegram did not take the link, so the file has to be uploaded. If the
// loadvidapi link does not open here either, the legacy chain gets its chance
async function downloadResult(sourceUrl: string, result: VideoResult, ctx: Context): Promise<VideoResult & { videoFilePath: string }> {
  if (result.videoFilePath) {
    return { ...result, videoFilePath: result.videoFilePath };
  }
  if (!result.videoFileUrl) {
    throw new Error(`No video to download for ${sourceUrl}`);
  }
  try {
    return { ...result, videoFilePath: await downloadFile(result.videoFileUrl) };
  } catch (error) {
    if (result.customBackend !== 'lvapi') {
      throw error;
    }
    ctx.logger.warn(`loadvidapi file for ${sourceUrl} could not be downloaded, falling back to legacy downloaders: ${error}`);
    newrelic.incrementMetric("features/download-video/loadvidapi-fallback", 1);
    const legacyResult = await processVideoUrl(sourceUrl, ctx, true, false);
    if (!legacyResult.success) {
      throw error;
    }
    return await downloadResult(sourceUrl, legacyResult, ctx);
  }
}

async function processVideoUrl(url: string, ctx: Context, isVideoRequired: boolean = true, useLoadVidApi: boolean = true): Promise<VideoResult> {
  let parsedUrl;
  let service: SupportedVideoService = 'other';
  let customBackend: 'proxy' | 'FSA' | 'lvapi' | undefined = undefined;
  try {
    ctx.logger.debug(`Processing URL: ${url}`);
    
    // Detect and resolve shorthand Instagram URLs by checking inclusion
    if (url.includes("instagram.com/share/reel/") || url.includes("instagram.com/share/")) {
      // Ensure URL ends with a slash
      const urlToResolve = url.endsWith('/') ? url : `${url}/`;
      const resolvedUrl = await resolveInstagramShorthandUrl(urlToResolve);
      if (resolvedUrl) {
        ctx.logger.debug(`Resolved shorthand Instagram URL to: ${resolvedUrl}`);
        url = resolvedUrl;
      } else {
        ctx.logger.error(`Failed to resolve shorthand Instagram URL: ${url}`);
        return { success: false };
      }
    }

    parsedUrl = new URL(url);
  } catch (error) {
    ctx.logger.error(`Error parsing URL: ${error}`);
    console.log(error);
    newrelic.noticeError(toError(error), { url });
    return { success: false };
  }
  const hostname = parsedUrl.hostname.replace(/^www\./, ""); // Remove 'www.' prefix if present

  ctx.logger.debug(`Hostname: "${hostname}"`);

  let videoFileUrl;
  let videoFilePath;

  if (hostname === "instagram.com") {
    if (ctx.chat?.id) {
      quietly(ctx, ctx.replyWithChatAction("upload_video"));
    }
    if (isVideoRequired){
      // Top-priority attempt: internal loadvidapi resolver
      videoFileUrl = useLoadVidApi ? await tryLoadVidApi(url, ctx) : undefined;
      if (videoFileUrl) {
        service = 'ig';
        customBackend = 'lvapi';
      }
    }
    // Legacy chain: Cobalt direct → Cobalt proxy → FastSaverAPI
    if (isVideoRequired && !videoFileUrl){
      // First attempt without proxy
      const directResult = await fetchInstagramVideoUrl(url, false);
      if (directResult.success) {
        videoFileUrl = directResult.url;
        service = 'ig';
      } else {
        // If direct attempt fails, try with proxy
        ctx.logger.debug(`Direct Instagram download failed, trying with proxy`);
        const proxyResult = await fetchInstagramVideoUrl(url, true);
        if (proxyResult.success) {
          videoFileUrl = proxyResult.url;
          service = 'ig'; // Mark as downloaded with proxy
          customBackend = 'proxy';
        }
      }

      if (!videoFileUrl) {
        ctx.logger.debug(`Both direct and proxy Instagram download failed, trying FastSaverAPI`);
        const fsaResult = await fetchInstagramVideoUrlFastSaver(url);
        if (fsaResult.success) {
          videoFileUrl = fsaResult.url;
          service = 'ig';
          customBackend = 'FSA'; // Mark as downloaded with FastSaverAPI
        }
      }
    }
    if (!videoFileUrl && !service.includes('ig')) {
      service = 'ig'; // Default to 'ig' for service type if both methods fail
    }
  }

  if (hostname === "youtube.com" || hostname === "youtu.be") {
    // For youtube, we should firstly check duration of a video
    // And downlaod video only if it smaller than 90 seconds
    const videoId = extractYoutubeVideoId(url);
    if (!videoId) {
      ctx.logger.error({
        msg: "Failed to extract video ID from URL",
        text: url,
      });
      return { success: false };
    }

    const videoMetadata = await fetchYoutubeVideoMetadata(videoId);
    if (videoMetadata.secondsDuration > 90) {
      ctx.logger.info({
        msg: "Video duration is too long",
        duration: videoMetadata.secondsDuration,
      });
      return { success: false };
    }
    if (ctx.chat?.id) {
      quietly(ctx, ctx.replyWithChatAction("upload_video"));
    }
    if (isVideoRequired){
      // Top-priority attempt: internal loadvidapi resolver
      videoFileUrl = useLoadVidApi ? await tryLoadVidApi(url, ctx) : undefined;
      if (videoFileUrl) {
        customBackend = 'lvapi';
      }

      if (!videoFileUrl) {
        // Legacy chain: try Cobalt without proxy first
        const cobaltToolsResult = await fetchYoutubeVideoUrl(url, false);
        videoFileUrl = cobaltToolsResult.url;

        // If first attempt fails, try with proxy
        if (!videoFileUrl) {
          ctx.logger.debug(`Direct YouTube download failed, trying with proxy`);
          const proxyResult = await fetchYoutubeVideoUrl(url, true);
          videoFileUrl = proxyResult.url;
        }

        if (!videoFileUrl) {
          // We need to use a fallback local yt-dlp download
          ctx.logger.debug(`Using yt-dlp to download video`);
          try {
            videoFilePath = await downloadVideo(url);
          } catch (error) {
            ctx.logger.error(`Error downloading video with yt-dlp:`);
            newrelic.noticeError(toError(error), { url, ctx: JSON.stringify(ctx) });
            console.log(error);
            throw error;
          }
        }
      }
  
      if (!videoFilePath && !videoFileUrl) {
        ctx.logger.error({
          msg: `Failed to download YT video`,
          url: url,
        });
        newrelic.noticeError(new Error("Total yt download error"), { url, ctx: JSON.stringify(ctx) });
        return { success: false };
      }
    }

    service = 'yt';
  }

  // Twitter parsing
  if (hostname == "twitter.com" || hostname == "x.com") {
    if (ctx.chat?.id) {
      quietly(ctx, ctx.replyWithChatAction("upload_video"));
    }
    if (isVideoRequired) {
      // Top-priority attempt: internal loadvidapi resolver
      videoFileUrl = useLoadVidApi ? await tryLoadVidApi(url, ctx) : undefined;
      if (videoFileUrl) {
        customBackend = 'lvapi';
      }
    }
    if (!videoFileUrl) {
      // Legacy chain: try without proxy first, then with proxy if needed
      let result = await fetchTwitterVideoUrl(url, false);

      // If direct attempt fails, try with proxy
      if (!result.success) {
        ctx.logger.debug(`Direct Twitter download failed, trying with proxy`);
        result = await fetchTwitterVideoUrl(url, true);
      }

      ctx.logger.debug(`Twitter result: ${JSON.stringify(result)}`);
      videoFileUrl = result.url;
    }
    service = 'tw';
  }

  // TikTok goes through loadvidapi only. Without a configured token the branch
  // is skipped entirely and TikTok links are ignored, exactly as before
  if (loadVidApi && (hostname === "tiktok.com" || hostname === "vm.tiktok.com" || hostname === "vt.tiktok.com")) {
    if (ctx.chat?.id) {
      quietly(ctx, ctx.replyWithChatAction("upload_video"));
    }
    if (isVideoRequired) {
      videoFileUrl = useLoadVidApi ? await tryLoadVidApi(url, ctx) : undefined;
      if (videoFileUrl) {
        customBackend = 'lvapi';
      }
    }
    service = 'tt';
  }

  if (hostname == "vk.com") {
    // Imagine that this url is a valid VK video
    const infoResult = await getVkVideoInfo(url);
    if (infoResult.duration > 240) {
      ctx.logger.info({
        msg: "Video duration is too long",
        duration: infoResult.duration,
      });
      return { success: false };
    }
    if (ctx.chat?.id) {
      quietly(ctx, ctx.replyWithChatAction("upload_video"));
    }

    const downloadedVideoPath = await downloadVideo(url);
    videoFilePath = downloadedVideoPath;
    service = 'vk';
  }

  if (!videoFileUrl && !videoFilePath && isVideoRequired) {
    ctx.logger.error({
      msg: `Failed to download video`,
      url: url,
    });
    newrelic.noticeError(new Error("Total video download error"), { url, ctx: JSON.stringify(ctx) });
    return { success: false };
  }

  return { success: true, videoFileUrl, videoFilePath, service, customBackend };
}

// A link is the cheapest way: Telegram takes the file itself and makes the cover.
// It refuses files over 20 MB and links it cannot open, those are uploaded
async function replyWithVideoResult(sourceUrl: string, result: VideoResult, ctx: Context): Promise<void> {
  if (result.videoFileUrl) {
    try {
      const caption = generateVideoCaption(sourceUrl, result.service, result.customBackend);
      await ctx.replyWithVideo(result.videoFileUrl, { caption, parse_mode: "HTML" });
      ctx.logger.info({ msg: "video sent by link", sourceUrl });
      return;
    } catch (error) {
      ctx.logger.warn({ msg: "Telegram did not take the video link, uploading the file", sourceUrl, error: String(error) });
    }
  }

  const { videoFilePath, service, customBackend } = await downloadResult(sourceUrl, result, ctx);
  try {
    const caption = generateVideoCaption(sourceUrl, service, customBackend);
    const uploadOptions = await getVideoUploadOptions(videoFilePath, videoTools);
    await ctx.replyWithVideo(new InputFile(videoFilePath), { ...uploadOptions, caption, parse_mode: "HTML" });
    ctx.logger.info({ msg: "video sent as a file", sourceUrl });
  } finally {
    await fs.rm(videoFilePath, { force: true });
  }
}

feature.on(
  "message:entities:url",
  logHandle("message-entities-url"),
  async (ctx, next) => {
    ctx.api.config.use(addReplyParam(ctx));

    const urls = ctx.entities("url");

    ctx.logger.debug(`Found URLs: ${JSON.stringify(urls)}`);

    // We need to scan if any of the URLs are from desired video platforms
    // We should target to:
    // Twitter
    // Instagram
    // Youtube

    for (const url of urls) {
      const { supported, service } = isSupportedVideoUrl(url.text);
      
      if (!supported) {
        ctx.logger.debug(`URL ${url.text} is not supported by video downloader`);
        continue;
      }

      try {
        const result = await processVideoUrl(url.text, ctx);

        if (!result.success) {
          continue;
        }
        // After processing urls and videos, we should look if we found some video file
        ctx.interactedWithUser = true;
        ctx.triggeredFeatures.push("download-video");

        newrelic.incrementMetric("features/download-video/requests", 1);
        await replyWithVideoResult(url.text, result, ctx);
        newrelic.incrementMetric("features/download-video/responses", 1);
      } catch (error) {
        // The error object of axios carries the signed link to the video
        ctx.logger.error({ msg: "Error processing message", error: String(error) });
        newrelic.noticeError(toError(error), { ctx: JSON.stringify(ctx) });
        newrelic.incrementMetric("features/download-video/errors", 1);
      } finally {
        return await next();
      }
    }
  }
);

// Function to fetch video URL or download video using Cobalt API with optional proxy
async function fetchTwitterVideoUrl(twitterUrl: string, useProxy: boolean = false) {
  const apiUrl = useProxy ? COBALT_PROXY_API_URL : COBALT_API_URL;
  try {
    const response = await axios.post(apiUrl, {
      url: twitterUrl
    }, {
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
    });

    console.log(`Twitter response (${useProxy ? 'proxy' : 'direct'}): ${JSON.stringify(response.data)}`);

    // Cobalt tunnel urls carry no file extension, so the reported filename must be
    // checked as well — tweets with photos must not be posted as videos
    const responseUrl = typeof response.data.url === 'string' ? response.data.url.toLowerCase() : '';
    const responseFilename = typeof response.data.filename === 'string' ? response.data.filename.toLowerCase() : '';
    const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.heic'].some(
      (ext) => responseUrl.includes(ext) || responseFilename.includes(ext)
    );

    if (['success', 'redirect', 'tunnel'].includes(response.data.status) && response.data.url && !isImage) {
      return { success: true, url: response.data.url };
    } else {
      return { success: false, message: response.data };
    }
  } catch (error) {
    console.error(`Error calling Cobalt API (${useProxy ? 'proxy' : 'direct'}):`, error);
    return { success: false, message: 'Error calling Cobalt API' };
  }
}

// Function to fetch video URL or download video using Cobalt API with optional proxy
async function fetchInstagramVideoUrl(instagramUrl: string, useProxy: boolean = false) {
  const apiUrl = useProxy ? COBALT_PROXY_API_URL : COBALT_API_URL;
  try {
    const response = await axios.post(apiUrl, {
      url: instagramUrl
    }, {
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
    });

    if (['success', 'redirect', 'tunnel'].includes(response.data.status) && response.data.url) {
      return { success: true, url: response.data.url };
    } else {
      console.log(`Cobalt API (${useProxy ? 'proxy' : 'direct'}) did not return a video URL:`, response.data);
      return { success: false, message: response.data };
    }
  } catch (error) {
    console.error(`Error calling Cobalt API (${useProxy ? 'proxy' : 'direct'}):`, error);
    return { success: false, message: error };
  }
}


async function fetchInstagramVideoUrlFastSaver(instagramUrl: string) {
  if (!FASTSAVER_API_TOKEN) {
    console.log('FSA_TOKEN is not provided in the configuration');
    return { success: false, message: 'FSA_TOKEN not configured' };
  }
  const apiUrl = `https://fastsaverapi.com/get-info?token=${FASTSAVER_API_TOKEN}&url=${encodeURIComponent(instagramUrl)}`;
  try {
    const response = await axios.get(apiUrl, {
      headers: { Accept: 'application/json' },
    });
    const data = response.data;
    if (!data.error && data.type === "video" && data.download_url) {
      return {
        success: true,
        url: data.download_url,
        usedFSA: true,
      };
    }
    return { success: false, message: data };
  } catch (error) {
    return { success: false, message: error };
  }
}


composer.inlineQuery(/(https?:\/\/(?:www\.|(?!www))[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|www\.[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|https?:\/\/(?:www\.|(?!www))[a-zA-Z0-9]+\.[^\s]{2,}|www\.[a-zA-Z0-9]+\.[^\s]{2,})/, async (ctx, next) => {
  const match = ctx.match; // regex match object
  const query = ctx.inlineQuery.query; // query string
  ctx.logger.debug(`Inline query: ${query}`);
  ctx.logger.debug(`Match: ${match}`);
  if (!match) {
    return;
  }
  try {
    const sourceUrl = match[0];
    const { success, videoFileUrl, videoFilePath, service } = await processVideoUrl(sourceUrl, ctx, false);

    if (!success) {
      return;
    }

    return ctx.answerInlineQuery([
      InlineQueryResultBuilder.videoMp4(
        `download-video-${randomUUID()}`,
        "Downloading video, click to send...",
        PH_LOADING_VIDEO_URL,
        PH_THUMBNAIL_URL,
        {
          caption: `Downloading video ${sourceUrl}. Please wait.`,
          parse_mode: "HTML",
          video_width: PH_VIDEO_WIDTH,
          video_height: PH_VIDEO_HEIGHT,
          video_duration: PH_VIDEO_DURATION,
          reply_markup: new InlineKeyboard()
            .text("Downloading...", "dweqwei902e09129e0")
        },
      )
    ], {
      cache_time: 1,
    })
  } catch (error) {
    ctx.logger.error(`Error processing inline query: ${error}`);
  } finally {
    newrelic.incrementMetric("features/download-video/inline-requests", 1);
    return next();
  }
})


composer.chosenInlineResult(/download-video-[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}/i, async (ctx: Context) => {
  const chosen = ctx.chosenInlineResult;
  ctx.logger.debug(`Received inline chosen result: ${JSON.stringify(chosen)}`)
  if (!chosen || !chosen.inline_message_id) return;
  const inlineMessageId = chosen.inline_message_id;
  const sourceUrl = chosen.query;
  ctx.logger.debug(`Chosen inline result for URL: ${sourceUrl} with inline_message_id: ${inlineMessageId}`);
  // Start asynchronous download and replacement
  downloadVideoAndReplace(sourceUrl, inlineMessageId, ctx).catch(err => {
    ctx.logger.error(`Error in downloadVideoAndReplace: ${err}`);
  });

  newrelic.incrementMetric("features/download-video/inline-chosen-video", 1);
});

async function downloadVideoAndReplace(sourceUrl: string, inlineMessageId: string, ctx: Context): Promise<void> {
  let localFilePath: string | undefined;
  try {
    ctx.logger.debug(`Starting download and replacement for URL: ${sourceUrl}`);
    const result = await processVideoUrl(sourceUrl, ctx, true);
    const { videoFileUrl } = result;
    if (!result.success) {
      ctx.logger.error(`Failed to process video URL: ${sourceUrl}`);
      await ctx.api.editMessageTextInline(inlineMessageId, `Failed to get video url. Sorry :( Please watch in your browser: ${sourceUrl}`);
      newrelic.noticeError(new Error(`Failed to get video url for: ${sourceUrl}`), {ctx: JSON.stringify(ctx), url: sourceUrl});
      return;
    }

    if (videoFileUrl) {
      try {
        const urlResult = await ctx.api.editMessageMediaInline(inlineMessageId, {
          type: 'video', 
          media: videoFileUrl,
          caption: generateVideoCaption(sourceUrl, result.service, result.customBackend),
          parse_mode: "HTML",
        })
        ctx.logger.debug(`Update result via url: ${JSON.stringify(urlResult)}`);
        if (urlResult === true){
          return;
        }
      } catch (ex) {
        ctx.logger.debug('URL download failed, fallback to usual download')
      }
    }

    // Ensure we have a local file (download if necessary)
    const { videoFilePath, service, customBackend } = await downloadResult(sourceUrl, result, ctx);
    localFilePath = videoFilePath;

    // Upload the video to the media storage chat to get a Telegram file_id
    ctx.logger.debug(`Uploading video from ${localFilePath} to media storage chat ${config.MEDIA_STORAGE_GROUP_ID}`);
    const uploadOptions = await getVideoUploadOptions(localFilePath, videoTools);
    const sentMsg = await ctx.api.sendVideo(config.MEDIA_STORAGE_GROUP_ID, new InputFile(localFilePath), uploadOptions);
    if (!sentMsg.video || !sentMsg.video.file_id) {
      ctx.logger.error("Failed to obtain file_id from uploaded video.");
      newrelic.noticeError(new Error("Failed to obtain file_id from uploaded video."), {ctx: JSON.stringify(ctx)});
      await ctx.api.editMessageTextInline(inlineMessageId, `Failed to upload video. Sorry, please watch in your browser: ${sourceUrl}`, {});
      return;
    }
    // Replace the placeholder inline message with the actual video
    ctx.logger.debug(`Editing inline message ${inlineMessageId} with file_id ${sentMsg.video.file_id}`);
    await ctx.api.editMessageMediaInline(
      inlineMessageId,
      {
        type: "video",
        media: sentMsg.video.file_id,
        caption: generateVideoCaption(sourceUrl, service, customBackend),
        parse_mode: "HTML",
        width: sentMsg.video.width,
        height: sentMsg.video.height,
        duration: sentMsg.video.duration,
        supports_streaming: true,
      },
      {}
    );
    newrelic.incrementMetric("features/download-video/inline-update-success", 1);
  } catch (error) {
    newrelic.incrementMetric("features/download-video/inline-update-error", 1);
    newrelic.noticeError(toError(error), {ctx: JSON.stringify(ctx)});
    ctx.logger.error(`Error in downloadVideoAndReplace: ${error}`);
    try {
      await ctx.api.editMessageTextInline(inlineMessageId, "An error occurred while processing the video.", {});
    } catch (editErr) {
      ctx.logger.error(`Failed to update inline message with error info: ${editErr}`);
    }
  } finally {
    if (localFilePath) {
      await fs.rm(localFilePath, { force: true });
    }
  }
}

export { composer as downloadVideoFeature };
