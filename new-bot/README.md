Gufovksy bot

Supported features:
- Video Download
  - Instagram
  - Youtube
- Cat Morpher

### Image search

Set `BRAVE_SEARCH_API_KEY` to enable [Brave Image Search](https://api-dashboard.search.brave.com/documentation/services/image-search) for `покажи`. The bot falls back to DuckDuckGo and Bing when Brave rejects the request or returns an empty result.

After sending an image successfully, `покажи` keeps the search results in memory for 12 hours. Repeating the query picks a random candidate from those results.

To stay within the free allowance, use a prepaid **Search** plan with **$0 prepayment** and **auto-reload off**. In **Usage limits**, set the Search plan's additional spend to **$0** so the displayed total is **$5 per month**. Brave enforces the limit across all keys on that plan. [Brave billing settings](https://api-dashboard.search.brave.com/documentation/resources/help-feedback)
