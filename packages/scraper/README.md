# @projectwallace/css-selection-scraper

Scrapes the CSS of a page with Playwright and returns summaries of it:

- `analysis`: [css-analyzer](https://github.com/projectwallace/css-analyzer) results per collector as plain JSON (the analyzer's `Map`s become objects; `unique` maps each value to its count) with `total`, `total_unique`, `uniqueness_ratio`, plus a `summary` for numeric counts and for specificity, including nested results such as `selectors.complexity` and `atrules.media`. Values are lowercased with the analyzer's `normalize` option. No locations or sequences.
- `http_status`: the status of the page's response (`undefined` when there was none, e.g. a `data:` URL). The page is still scraped when the status is 4xx/5xx.
- `sources`: the raw CSS as collected by css-scraper, one `{ type, url, css, ... }` entry per stylesheet.
- `coverage`: [css-code-coverage](https://github.com/projectwallace/css-code-coverage) line and byte coverage, for the whole page and per stylesheet. These are measured on prettified CSS, so bytes are not the shipped file size.

The CSS itself is collected with [css-scraper](https://github.com/projectwallace/css-scraper).

## Usage

```ts
import { chromium } from 'playwright'
import { create_user_agent, is_skipped, scrape } from '@projectwallace/css-selection-scraper'

const browser = await chromium.launch()
const context = await browser.newContext({ userAgent: await create_user_agent(browser) })
const page = await context.newPage()
const result = await scrape(page, 'https://example.com')
await browser.close()

if (is_skipped(result)) {
	result.skip_reason // 'robots.txt' | 'robots-meta'
	result.http_status // number, only known for 'robots-meta'
} else {
	result.http_status // 200
	result.sources[0].css // 'a { color: red }'
	result.analysis.colors.unique // { red: 3, '#fff': 1 }
	result.coverage.line_coverage_ratio // 0.57
	result.coverage.stylesheets // [{ url, total_lines, covered_lines, ... }]
}
```

The CSS is collected once the network is idle, or after 8 seconds when a page keeps making requests (ads, analytics, polling). CSS that loads later than that is missed.

The analysis runs in a worker thread, so slow CSS doesn't block your process. Pass a signal to stop it: `scrape(page, url, { signal })`. The signal does not stop the page from loading; close the page for that.

CSS coverage only works in Chromium. A stylesheet that is inline in the page is reported under the page's URL.

## Robots rules

A URL is skipped, and `scrape()` returns `{ url, skip_reason }` instead of data, when:

- `skip_reason: 'robots.txt'`: the site's `/robots.txt` disallows `ProjectWallaceCssSelectionScraper` (or `*`) for the URL. The page is not requested. A robots.txt that is missing, fails or times out (10s) counts as allowed.
- `skip_reason: 'robots-meta'`: the page has `<meta name="robots">` or `<meta name="ProjectWallaceCssSelectionScraper">` with `none` or `noindex`. The HTML is requested to read the tag, but nothing is analyzed.

## User agent

`create_user_agent(browser)` returns the browser's own user agent (so sites don't block an unknown client), with `HeadlessChrome` changed to `Chrome` and our details appended:

```
Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.88 Safari/537.36 ProjectWallaceCssSelectionScraper/0.1 (+https://www.projectwallace.com/docs/css-selection-scraper)
```

## Development

Install the browser once, then run the scripts from this folder or from the repo root (see [CONTRIBUTING.md](../../CONTRIBUTING.md)):

```sh
pnpm exec playwright install chromium
pnpm test
```
