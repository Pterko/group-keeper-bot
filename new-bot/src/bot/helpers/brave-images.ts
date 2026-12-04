import axios from "axios";

interface BraveImageSearchResponse {
  results?: Array<{
    properties?: { url?: string | null };
    thumbnail?: { src?: string | null };
  }>;
}

export async function searchBraveImages(query: string, token: string, count: number): Promise<string[]> {
  const { data } = await axios.get<BraveImageSearchResponse>("https://api.search.brave.com/res/v1/images/search", {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": token,
    },
    params: { q: query, count, country: "ALL", safesearch: "off" },
    timeout: 5_000,
    maxRedirects: 0,
  });

  if (!Array.isArray(data?.results)) {
    throw new Error("Brave returned a response without image results");
  }

  const urls = data.results
    .map((result) => result.properties?.url || result.thumbnail?.src)
    .filter((url): url is string => typeof url === "string" && /^https?:\/\//i.test(url));
  return [...new Set(urls)];
}
