import { X509Certificate } from "node:crypto";
import https from "node:https";
import axios, { AxiosError } from "axios";

// Дорога к домашнему серверу модели: адрес, ключ и сертификат шлюза

export type QwenServer = { url: string; key: string; agent?: https.Agent };

// Доверяем только этому сертификату, а не всем центрам сертификации: чужой сервер по
// тому же адресу не получит ни ключа, ни переписки. Имя берём из самого сертификата,
// потому что адрес у шлюза домашний и с именем не совпадает.
// certificate: файл PEM одной строкой в base64, чтобы поместился в .env
export function agentFor(url: string, certificate: string): https.Agent {
  if (new URL(url).protocol !== "https:") {
    throw new Error("LLM_CERT is set, so LLM_URL must start with https://");
  }
  let parsed: X509Certificate;
  try {
    parsed = new X509Certificate(Buffer.from(certificate, "base64"));
  } catch {
    throw new Error("LLM_CERT is not a certificate in base64");
  }
  const servername = /DNS:([^\s,]+)/.exec(parsed.subjectAltName ?? "")?.[1];
  if (!servername) {
    throw new Error("LLM_CERT has no DNS name");
  }
  return new https.Agent({ ca: parsed.toString(), servername });
}

const TIMEOUT_MS = 180_000;

export async function postToQwen<T>(
  { url, key, agent }: QwenServer,
  body: object,
  signal?: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  // Свой timeout у axios по https соединение не закрывает, и модель досчитывала бы
  // брошенный ответ, пока ждут следующие вопросы
  const stop = new AbortController();
  const abort = () => stop.abort();
  let isLate = false;
  const timer = setTimeout(() => {
    isLate = true;
    abort();
  }, timeoutMs);
  if (signal?.aborted) {
    abort();
  }
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const { data } = await axios.post<T>(
      new URL("/v1/chat/completions", url).href,
      body,
      {
        headers: { Authorization: `Bearer ${key}` },
        httpsAgent: agent,
        // Ключ и переписка не должны уйти на другой адрес, даже через прокси из окружения
        proxy: false,
        maxRedirects: 0,
        maxContentLength: 1024 * 1024,
        signal: stop.signal,
      },
    );
    return data;
  } catch (error) {
    if (isLate && axios.isCancel(error)) {
      throw new AxiosError(
        `model did not answer in ${timeoutMs} ms`,
        AxiosError.ECONNABORTED,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function checkQwen({ url, key, agent }: QwenServer) {
  await axios.get(new URL("/health", url).href, {
    headers: { Authorization: `Bearer ${key}` },
    httpsAgent: agent,
    proxy: false,
    maxRedirects: 0,
    signal: AbortSignal.timeout(5000),
  });
}
