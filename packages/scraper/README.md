# @projectwallace/css-selection-scraper

Scrapes the CSS of a page with Playwright and returns summaries of it:

- `analysis`: [css-analyzer](https://github.com/projectwallace/css-analyzer) results per collector as plain JSON (the analyzer's `Map`s become objects; `unique` maps each value to its count) with `total`, `total_unique`, `uniqueness_ratio`, plus a `summary` for numeric counts and for specificity, including nested results such as `selectors.complexity` and `atrules.media`. Values are lowercased with the analyzer's `normalize` option. No locations or sequences.
- `coverage`: [css-code-coverage](https://github.com/projectwallace/css-code-coverage) line and byte coverage, for the whole page and per stylesheet. These are measured on prettified CSS, so bytes are not the shipped file size.

The CSS itself is collected with [css-scraper](https://github.com/projectwallace/css-scraper).

## Usage

```ts
import { chromium } from 'playwright'
import { create_user_agent, is_skipped, scrape } from '@projectwallace/css-selection-scraper'

const browser = await chromium.launch()
// The page must use our user agent: scrape() throws without it
const context = await browser.newContext({ userAgent: await create_user_agent(browser) })
const page = await context.newPage()
const result = await scrape(page, 'https://example.com')
await browser.close()

if (is_skipped(result)) {
	result.skipped // 'robots.txt' | 'robots-meta'
} else {
	result.analysis.colors.unique // { red: 3, '#fff': 1 }
	result.coverage.line_coverage_ratio // 0.57
	result.coverage.stylesheets // [{ url, total_lines, covered_lines, ... }]
}
```

CSS coverage only works in Chromium. A stylesheet that is inline in the page is reported under the page's URL.

## Robots rules

A URL is skipped, and `scrape()` returns `{ url, skipped }` instead of data, when:

- `skipped: 'robots.txt'`: the site's `/robots.txt` disallows `ProjectWallaceCssSelectionScraper` (or `*`) for the URL. The page is not requested. A robots.txt that is missing, fails or times out (10s) counts as allowed.
- `skipped: 'robots-meta'`: the page has `<meta name="robots">` or `<meta name="ProjectWallaceCssSelectionScraper">` with `none` or `noindex`. The HTML is requested to read the tag, but nothing is analyzed.

## User agent

`create_user_agent(browser)` returns the browser's own user agent (so sites don't block an unknown client), with `HeadlessChrome` changed to `Chrome` and our details appended:

```
Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.88 Safari/537.36 ProjectWallaceCssSelectionScraper/0.1 (+https://www.projectwallace.com/docs/css-selection-scraper)
```

### Docs page for projectwallace.com

Ready to paste as `/docs/css-selection-scraper`, in the style of [/docs/css-scraper](https://www.projectwallace.com/docs/css-scraper):

> **CSS Selection Scraper**
>
> **Purpose**: This bot loads public-facing pages in a real browser (Chromium) and analyzes their CSS to generate statistics for https://www.projectwallace.com. It does not log in, submit forms or interact with the page.
>
> **User-Agent string**: the user agent of the Chromium that is used, followed by `ProjectWallaceCssSelectionScraper/0.1 (+https://www.projectwallace.com/docs/css-selection-scraper)`
>
> **Behavior**: loads the page with JavaScript enabled and reads its stylesheets, `<style>` tags, inline styles and CSS code coverage. HTTP GET only.
>
> **Opting out**: the bot respects `robots.txt` and robots meta tags. Add this to your `robots.txt`:
>
> ```
> User-agent: ProjectWallaceCssSelectionScraper
> Disallow: /
> ```
>
> or add `<meta name="robots" content="noindex">` (or `none`) to a page, or `<meta name="ProjectWallaceCssSelectionScraper" content="noindex">` to target only this bot. Pages are then skipped. A missing or unreachable `robots.txt` is treated as allowed.
>
> **Contact**: same address as on the CSS Scraper page.

Also add a line on the existing `/docs/css-scraper` page that points to this page for site owners who want to opt out of the browser-based scraper.

## Development

Install the browser once, then run the scripts from this folder or from the repo root (see [CONTRIBUTING.md](../../CONTRIBUTING.md)):

```sh
pnpm exec playwright install chromium
pnpm test
```
