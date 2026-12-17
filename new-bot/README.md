Gufovksy bot

Supported features:
- Video Download
  - Instagram
  - Youtube
- Cat Morpher

### Image search

Set `BRAVE_SEARCH_API_KEY` and `SERPKITE_API_KEY` to enable Brave Image Search and SerpKite for `покажи`. On a cache miss with both keys configured, the bot randomly chooses which provider to try first. It tries the other provider after an error or empty result, followed by DuckDuckGo and Bing. [Brave Image Search](https://api-dashboard.search.brave.com/documentation/services/image-search)

After sending an image successfully, `покажи` keeps the search results in memory for 12 hours. Repeating the query picks a random candidate from those results.

To stay within the free allowance, use a prepaid **Search** plan with **$0 prepayment** and **auto-reload off**. In **Usage limits**, set the Search plan's additional spend to **$0** so the displayed total is **$5 per month**. Brave enforces the limit across all keys on that plan. [Brave billing settings](https://api-dashboard.search.brave.com/documentation/resources/help-feedback)

The bot verifies the SerpKite **Free** plan through the free account endpoint before requesting one page of Google Images for one credit. SerpKite declines requests when the credit balance is exhausted, and all keys on the account share that balance. [SerpKite billing](https://serpkite.com/docs/credits-and-billing)
