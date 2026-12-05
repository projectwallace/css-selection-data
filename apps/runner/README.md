# @projectwallace/css-selection-runner

Runs the [scraper](../../packages/scraper) over a list of URLs and prints the results as JSON to stdout. Writing the data to a remote location is not implemented yet.

## Usage

Install the browser once:

```sh
pnpm exec playwright install chromium
```

Then run it with one or more URLs (defaults to `https://example.com`):

```sh
pnpm start https://projectwallace.com https://example.com
```

Run it from this folder, or from the repo root with `pnpm --filter @projectwallace/css-selection-runner start <urls>`. A plain `pnpm start` at the root runs every workspace that has a `start` script.

The output is an array with one `ScrapeResult` per URL: `{ url, analysis, coverage }`. See the [scraper README](../../packages/scraper/README.md) for the shape.

## Development

```sh
pnpm test
```
