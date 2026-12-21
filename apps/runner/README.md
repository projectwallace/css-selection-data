# @projectwallace/css-selection-runner

Runs the [scraper](../../packages/scraper) over the most popular websites and writes the CSS and the analysis of each site to disk, so the data can be handed to an analyst. Works down a list of sites, in parallel, and can be stopped and started again at any time.

## Usage

Install the browser once:

```sh
pnpm exec playwright install chromium
```

Then run two commands from this folder (or from the repo root with `pnpm --filter @projectwallace/css-selection-runner start ...`):

```sh
pnpm start list    # once: build the list of sites
pnpm start crawl   # long running: scrape the list
```

Everything is kept in `--out`, which defaults to `./data` (in `.gitignore`) for all commands. `crawl` is the one that fills the disk. Press Ctrl-C to stop (running sites finish first; press it again to stop right now) and run the same command to continue. It ends when the list is done, or when free disk space drops below `--min-free-gb`.

### `list`

Builds the list of origins in `<dir>`, from the [Chrome UX Report](https://almanac.httparchive.org/en/2025/methodology#chrome-ux-report) top list: a monthly CSV with the columns `origin,rank` (`rank` is a bucket: 1000, 5000, 10000, ...). Only the homepage of every origin is scraped, so `example.com` and `www.example.com` are separate sites.

- `--out <dir>`: where the list is kept (default `./data`)
- `--max-rank <n>`: only origins in the top `n` (default 100000)
- The order of the list is the rank, which is only a bucket (1000, 5000, ...). Sites with the same rank keep the order of the CSV file, which is the order they are scraped in. Run `list` again to fill in that order for a list made before.
- `--source <url|file>`: where to read the list from, a (gzipped) CSV
- The download is cached per month in `<dir>/cache`. Running `list` again changes nothing; raising `--max-rank` or a new month only adds the new origins, existing progress stays. A download that is not a valid list is rejected and leaves the list untouched.

### `list view [--limit <n>]`

Prints the sites on the list by rank, one `rank origin` per line (separated by a tab), so it can be piped into `head` or `grep`: `pnpm start list view --limit=100`. Shows all sites without `--limit`.

### `crawl`

- `--out <dir>`: the folder with the list (default `./data`)
- `--concurrency <n>`: sites scraped at the same time (default 4)
- `--limit <n>`: stop after `n` sites
- `--min-free-gb <n>`: stop cleanly when the disk has less free space (default 10)
- `--site-timeout <s>`: give up on a site after this many seconds (default 20)
- `--max-site-mb <n>`: sites whose CSS and result are bigger are skipped as `too_large` (default 256)

You can run a second `crawl` on the same `<dir>` in parallel, sites are never scraped twice. A site that fails (timeout, DNS error, crash) is recorded as `failed` and retried by a later run, up to 3 attempts in total. A page that answers with 4xx/5xx is scraped like any other; its `http_status` is in the metadata.

In a terminal `crawl` shows a live dashboard that updates every second: progress and ETA, how many sites are being scraped (and which), the results with the reasons for skips and failures, and how much data is on disk and how much space is left. The success rate is scraped sites out of scraped plus failed ones; skipped sites are not counted as failures. When the output is not a terminal (a pipe, CI, a log file) it writes one plain line every 30 seconds instead. A summary is printed when it stops.

### `scrape [--out <dir>] [url...]`

Scrapes the given URLs (default `https://example.com`; `pnpm start https://example.com` works too). Without `--out` the output is a JSON array with `{ url, http_status, analysis, coverage }` per URL on stdout; skipped and failed URLs are logged to stderr (`skipped <url> (<reason>)`, `failed <url> (<error>)`) and left out. With `--out` the same folders as `crawl` are written, one per origin. Exits with 1 when a URL failed.

The browser identifies itself with the scraper's user agent. Sites that disallow it through `robots.txt` or a robots meta tag are skipped. See the [scraper README](../../packages/scraper/README.md).

## What ends up on disk

```
<dir>/
  state.sqlite                one row per site: status, http_status, duration, css_bytes, disk_bytes, coverage ratios, folder, ...
  cache/crux-2026-12.csv.gz   the downloaded list
  sites/<hostname>/           one folder per site (http sites and other ports get a suffix)
    1.css, 2.css, ...         every stylesheet of the page, as shipped
    sources.json              which file is which stylesheet (type, url)
    result.json               { analysis, coverage }
    meta.json                 status (success | skipped | failed), http_status, skip_reason, error, duration_ms, disk_bytes, ...
```

Skipped and failed sites only have a `meta.json`. Hand over the whole folder: `state.sqlite` can be queried with SQL, for example `SELECT status, COUNT(*) FROM sites GROUP BY status`.

## How it works

```mermaid
flowchart TD
  index[index.ts: commands and flags, citty] --> list[commands/list] & crawl[commands/crawl] & urls[commands/urls]
  list --> crux[list/crux: download, validate, parse]
  crux --> queue
  crawl --> pool[crawl/pool: N workers, shutdown, disk guard]
  pool --> queue[state/queue: SiteQueue, SQLite]
  pool --> siterun[crawl/site-run: one site, watchdog] --> browsers[crawl/browser-pool: Playwright]
  siterun --> scraper[packages/scraper]
  pool --> store[store/site-store: atomic site folders]
  crawl --> reporter[ui/reporter: live dashboard or plain lines] --> dashboard[ui/dashboard: pure render] & region[ui/live-region: redraw in place]
  crawl --> reconcile[state/reconcile: folders to DB] --> queue & store
  urls --> siterun & store
```

- The site folders are the source of truth for finished sites; `state.sqlite` is the work queue and an index. A folder is written to a temporary name and renamed, so a crash never leaves a half-written site.
- One site can never stop the crawl: every site has its own browser context, a worker thread for the analysis (so slow CSS can be cut off) and a watchdog, and a timeout, crash, bad page or failing write is recorded as `failed` for that site only. After many failures in a row the workers back off (the network is probably down). If the browser cannot start at all the crawl stops with an error, and the sites are not marked as failed.
- Claims on the queue are leases: a killed process leaves sites that become available again after a few minutes. On start, finished folders whose row was never updated are picked up from disk.
- Showing progress can never get in the way of the crawl: `crawl` hands the reporter plain numbers, and an error in the reporter is logged and ignored. `ui/dashboard.ts` is a pure function from numbers to lines, so it is tested without a terminal.
- Each module has one job and gets its collaborators passed in: only `state/db.ts` uses SQLite, only `store/` touches the `sites` folders, only `crawl/browser-pool.ts` uses Playwright.

## Development

```sh
pnpm test
```
