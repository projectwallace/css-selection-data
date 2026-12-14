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

The browser identifies itself with the scraper's user agent. URLs that disallow it through `robots.txt` or a robots meta tag are logged to stderr (`skipped <url> (<reason>)`) and left out of the output. Otherwise the output is an array with one `ScrapeResult` per URL: `{ url, analysis, coverage }`. See the [scraper README](../../packages/scraper/README.md) for the shape.

## The list of sites

`list` builds the list of sites to scrape, from the [Chrome UX Report](https://almanac.httparchive.org/en/2025/methodology#chrome-ux-report) top list: a monthly CSV with the columns `origin,rank` (`rank` is a bucket: 1000, 5000, 10000, ...). The list is stored in `<dir>/state.sqlite`.

```sh
pnpm start list                  # same as: pnpm start list --out ./data
pnpm start list view --limit=100 # print the first 100 sites on the list
```

- `--out <dir>`: where the list and everything else is kept (default `./data`, which is in `.gitignore`)
- `--max-rank <n>`: only origins in the top `n` (default 100000)
- `--source <url|file>`: where to read the list from, a (gzipped) CSV
- The download is cached per month in `<dir>/cache`. Running `list` again changes nothing; raising `--max-rank` or a new month only adds the new origins, existing rows are kept. A download that is not a valid list is rejected and leaves the list untouched.
- The order of the list is the rank, which is only a bucket (1000, 5000, ...). Sites with the same rank keep the order of the CSV file, which is the order they are scraped in. Run `list` again to fill in that order for a list made before.
- `list view` prints the sites on the list in that order, one `rank origin` per line (separated by a tab), so it can be piped into `head` or `grep`. `--limit <n>` shows the first `n` only (default: all).
- Every origin is one site: `example.com` and `www.example.com` are separate entries, and only the homepage will be scraped.

## Development

```sh
pnpm test
```
