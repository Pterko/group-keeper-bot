import axios from "axios";

const BASE_URL = "https://api.serpkite.com/v1";

interface SerpKiteAccount {
  plan: "free" | "paid";
}

interface SerpKiteImageSearchResponse {
  results?: Array<{ image_url?: string | null; thumbnail_url?: string | null }>;
}

export async function searchSerpKiteImages(query: string, token: string, count: number): Promise<string[]> {
  const options = {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
    timeout: 5_000,
    maxRedirects: 0,
  };

  // The account endpoint is free. Image search on the Free plan uses prepaid credits.
  const { data: account } = await axios.get<SerpKiteAccount>(`${BASE_URL}/account`, options);
  if (account?.plan !== "free") {
    throw new Error("SerpKite image search requires the Free plan");
  }

  const { data } = await axios.post<SerpKiteImageSearchResponse>(
    `${BASE_URL}/images`,
    { q: query, engine: "google", page: 1, num: count },
    options,
  );

  if (!Array.isArray(data?.results)) {
    throw new Error("SerpKite returned a response without image results");
  }

  const urls = data.results
    .map((result) => [result?.image_url, result?.thumbnail_url]
      .find((url) => typeof url === "string" && /^https?:\/\//i.test(url)))
    .filter((url): url is string => typeof url === "string");
  return [...new Set(urls)];
}
