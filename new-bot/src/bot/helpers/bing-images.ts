import axios from "axios";
import { JSDOM } from "jsdom";

function getImageUrl(result: Element): string | undefined {
  try {
    const { murl } = JSON.parse(result.getAttribute("m") ?? "");
    if (typeof murl !== "string") return;

    const url = new URL(murl);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    // A malformed result should not discard the rest of the page.
  }
}

export async function searchBingImages(query: string, safe = false): Promise<string[]> {
  const { data } = await axios.get<string>("https://www.bing.com/images/search", {
    params: { q: query, setlang: "ru", adlt: safe ? "strict" : "off" },
    responseType: "text",
    timeout: 5_000,
    maxContentLength: 4 * 1024 * 1024,
    validateStatus: (status) => status === 200,
  });

  // Bing renders the original image URLs in the search cards' metadata.
  const results = JSDOM.fragment(data).querySelectorAll("a.iusc[m]");
  const urls = Array.from(results, getImageUrl).filter((url): url is string => Boolean(url));
  return [...new Set(urls)];
}
