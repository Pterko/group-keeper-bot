import { setTimeout as sleep } from "node:timers/promises";
import axios from "axios";

export type LoadVidApiJobStatus = "PENDING" | "ACTIVE" | "COMPLETED" | "FAILED";

export interface LoadVidApiJob {
  jobId: string;
  status: LoadVidApiJobStatus;
  resultUrl?: string | null;
  lastError?: string | null;
  detectedService?: string | null;
}

type LogInput = string | Record<string, unknown>;

export interface LoadVidApiLogger {
  debug: (msg: LogInput) => void;
  info: (msg: LogInput) => void;
  warn: (msg: LogInput) => void;
  error: (msg: LogInput) => void;
}

export class LoadVidApiError extends Error {}

// 400 on job creation: the service does not support this URL, retrying is pointless
export class LoadVidApiUnsupportedUrlError extends LoadVidApiError {}

// 401: the configured LOADVIDAPI_TOKEN is invalid
export class LoadVidApiAuthError extends LoadVidApiError {}

export class LoadVidApiJobFailedError extends LoadVidApiError {
  public readonly job: LoadVidApiJob;

  constructor(job: LoadVidApiJob) {
    super(`loadvidapi job ${job.jobId} failed: ${job.lastError ?? "unknown reason"}`);
    this.job = job;
  }
}

// The job did not reach a final status in time. The API has no cancellation,
// so the server-side job is simply abandoned — that is expected
export class LoadVidApiTimeoutError extends LoadVidApiError {
  public readonly jobId: string;

  constructor(jobId: string, timeoutMs: number) {
    super(`loadvidapi job ${jobId} did not finish within ${timeoutMs}ms`);
    this.jobId = jobId;
  }
}

export interface LoadVidApiClientOptions {
  baseUrl: string;
  token: string;
  logger?: LoadVidApiLogger;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  jobTimeoutMs?: number;
}

export function createLoadVidApiClient(options: LoadVidApiClientOptions) {
  const {
    baseUrl,
    token,
    logger = console,
    requestTimeoutMs = 10_000,
    pollIntervalMs = 2_500,
    jobTimeoutMs = 120_000,
  } = options;

  const api = axios.create({
    baseURL: baseUrl,
    timeout: requestTimeoutMs,
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: null,
  });

  function throwIfUnauthorized(status: number, context: string): void {
    if (status === 401) {
      logger.error({ msg: `loadvidapi rejected the configured token (401) during ${context}, check LOADVIDAPI_TOKEN` });
      throw new LoadVidApiAuthError(`loadvidapi returned 401 during ${context}`);
    }
  }

  async function createJob(videoUrl: string): Promise<LoadVidApiJob> {
    const response = await api.post("/jobs", { videoUrl });
    throwIfUnauthorized(response.status, "job creation");
    if (response.status === 400) {
      throw new LoadVidApiUnsupportedUrlError(`loadvidapi does not support this URL: ${videoUrl}`);
    }
    if (response.status !== 201) {
      throw new LoadVidApiError(`loadvidapi job creation failed with HTTP ${response.status}`);
    }
    const job = response.data as LoadVidApiJob;
    logger.info({ msg: "loadvidapi job created", jobId: job.jobId, videoUrl });
    return job;
  }

  async function waitForResult(jobId: string): Promise<LoadVidApiJob> {
    const deadline = Date.now() + jobTimeoutMs;
    for (;;) {
      let job: LoadVidApiJob | undefined;
      try {
        const response = await api.get(`/jobs/${jobId}`);
        throwIfUnauthorized(response.status, "status polling");
        if (response.status === 200) {
          job = response.data as LoadVidApiJob;
        } else {
          logger.warn({ msg: "loadvidapi polling returned unexpected HTTP status", jobId, status: response.status });
        }
      } catch (error) {
        if (error instanceof LoadVidApiError) {
          throw error;
        }
        // Transient network errors should not kill the job before the deadline
        logger.warn({ msg: "loadvidapi polling request failed", jobId, error: String(error) });
      }

      if (job?.status === "COMPLETED") {
        logger.info({ msg: "loadvidapi job completed", jobId, detectedService: job.detectedService });
        return job;
      }
      if (job?.status === "FAILED") {
        logger.info({ msg: "loadvidapi job failed", jobId, lastError: job.lastError });
        throw new LoadVidApiJobFailedError(job);
      }

      if (Date.now() + pollIntervalMs > deadline) {
        logger.info({ msg: "loadvidapi job timed out on the client side", jobId });
        throw new LoadVidApiTimeoutError(jobId, jobTimeoutMs);
      }
      await sleep(pollIntervalMs);
    }
  }

  // Result links can be short-lived: use the link right away, never store it
  async function resolve(videoUrl: string): Promise<{ job: LoadVidApiJob; resultUrl: string }> {
    const created = await createJob(videoUrl);
    const job = await waitForResult(created.jobId);
    if (!job.resultUrl) {
      throw new LoadVidApiError(`loadvidapi job ${job.jobId} completed without resultUrl`);
    }
    return { job, resultUrl: job.resultUrl };
  }

  return { createJob, waitForResult, resolve };
}

export type LoadVidApiClient = ReturnType<typeof createLoadVidApiClient>;
