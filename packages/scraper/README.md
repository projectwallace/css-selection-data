# @projectwallace/css-selection-scraper

Scrapes the CSS of a page with Playwright and returns summaries of it:

- `analysis`: [css-analyzer](https://github.com/projectwallace/css-analyzer) results per collector as plain JSON (the analyzer's `Map`s become objects, e.g. `unique: { red: { count: 3 } }`) with `total`, `total_unique`, `uniqueness_ratio`, plus a `summary` for numeric counts and for specificity, including nested results such as `selectors.complexity` and `atrules.media`. Values are lowercased with the analyzer's `normalize` option. No locations or sequences.
- `coverage`: [css-code-coverage](https://github.com/projectwallace/css-code-coverage) line and byte coverage, for the whole page and per stylesheet. These are measured on prettified CSS, so bytes are not the shipped file size.

The CSS itself is collected with [css-scraper](https://github.com/projectwallace/css-scraper).

## Usage

```ts
import { chromium } from 'playwright'
import { scrape } from '@projectwallace/css-selection-scraper'

const browser = await chromium.launch()
const page = await browser.newPage()
const result = await scrape(page, 'https://example.com')
await browser.close()

result.analysis.colors.unique // { red: { count: 3 }, '#fff': { count: 1 } }
result.coverage.line_coverage_ratio // 0.57
result.coverage.stylesheets // [{ url, total_lines, covered_lines, ... }]
```

CSS coverage only works in Chromium. A stylesheet that is inline in the page is reported under the page's URL.

## Development

Install the browser once, then run the scripts from this folder or from the repo root (see [CONTRIBUTING.md](../../CONTRIBUTING.md)):

```sh
pnpm exec playwright install chromium
pnpm test
```
