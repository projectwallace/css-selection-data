# @projectwallace/css-selection-runner

Runs the [scraper](../../packages/scraper) over the most popular websites and writes the CSS and the analysis of each site to disk or to [Cloudflare R2](#storing-the-sites-in-cloudflare-r2), so the data can be handed to an analyst. Works down a list of sites, in parallel, and can be stopped and started again at any time.

## Usage

Install the browser once:

```sh
pnpm exec playwright install chromium
```

Then run two commands from this folder (or from the repo root with `pnpm --filter @projectwallace/css-selection-runner start ...`):

```sh
pnpm start list    # once: build the list of sites
pnpm start crawl   # long running: scrape the list into R2 (or add --store disk)
```

`crawl` uploads the sites to Cloudflare R2 by default: do [the setup](#setup-once) first, or pass `--store disk`. The list and `state.sqlite` are kept in `--out`, which defaults to `./data` (in `.gitignore`) for all commands; with `--store disk` the sites go there too. Press Ctrl-C to stop (running sites finish first; press it again to stop right now) and run the same command to continue. It ends when the list is done, or when free disk space drops below `--min-free-gb`.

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
- `--no-retry`: leave the sites that failed in an earlier run alone, only scrape new ones
- `--min-free-gb <n>`: stop cleanly when the disk has less free space (default 10)
- `--site-timeout <s>`: give up on a site after this many seconds (default 20)
- `--max-site-mb <n>`: sites whose CSS and result are bigger are skipped as `too_large` (default 256)
- `--store <r2|disk>`: where the site files go (default `r2`, which needs [the R2 setup](#setup-once); `disk` writes `<dir>/sites` instead). With `r2` every successful site is uploaded as one archive to the bucket in `.env` and nothing is written to `<dir>/sites`; the list and `state.sqlite` stay in `<dir>`, and a copy of `state.sqlite` is uploaded when the crawl stops. If R2 cannot be reached the crawl stops cleanly and the site is given back, so no sites are marked as failed. See [below](#storing-the-sites-in-cloudflare-r2).

You can run a second `crawl` on the same `<dir>` in parallel, sites are never scraped twice. A site that fails (timeout, DNS error, crash) is recorded as `failed` and retried by a later run (unless it has `--no-retry`), up to 3 attempts in total. A page that answers with 4xx/5xx is scraped like any other; its `http_status` is in the metadata.

In a terminal `crawl` shows a live dashboard that updates every second: progress and ETA, how many sites are being scraped (and which), the results with the reasons for skips and failures, and how much data is stored: in R2 the size of the bucket and how much of the free 10 GB is left (and the estimated monthly cost above it), on disk the data written and the free space. The success rate is scraped sites out of scraped plus failed ones; skipped sites are not counted as failures. When the output is not a terminal (a pipe, CI, a log file) it writes one plain line every 30 seconds instead. A summary is printed when it stops.

### `scrape [--out <dir>] [--store r2] [url...]`

Scrapes the given URLs (default `https://example.com`; `pnpm start https://example.com` works too). Without `--out` the output is a JSON array with `{ url, http_status, analysis, coverage }` per URL on stdout; skipped and failed URLs are logged to stderr (`skipped <url> (<reason>)`, `failed <url> (<error>)`) and left out. With `--out` the same folders as `crawl` are written, one per origin; with `--store r2` the same archives as `crawl`. Exits with 1 when a URL failed.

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

Only successful sites get a folder (or an archive in R2): skipped and failed sites live in `state.sqlite` only, with their `skip_reason` or `error`. Hand over the whole folder: `state.sqlite` can be queried with SQL, for example `SELECT status, COUNT(*) FROM sites GROUP BY status`.

### `sync`

Uploads the site folders in `<dir>/sites` to R2, one `sites/<slug>.tar.gz` per folder, the same archives `crawl` writes. Use it once to move a crawl that was written with `--store disk`.

- `--out <dir>`: the folder with `sites/` (default `./data`)
- `--concurrency <n>`: sites read, packed and uploaded at the same time (default 16)
- `--limit <n>`: upload at most `n` sites
- `--dry-run`: only count what would be uploaded
- `--verify <n>`: upload nothing; download `n` random sites and compare every file byte for byte with the folder on disk. Exits with 1 when one differs.

It lists the bucket first and skips folders that are already there and have not changed since (a site that was scraped again is uploaded again), so stop it with Ctrl-C and run it again to continue. Unfinished folders (no `meta.json`) and folders of skipped or failed sites (written by older versions) are skipped. It never deletes anything: remove `<dir>/sites` yourself after a clean `sync --verify 200`. When it is done it uploads a copy of `state.sqlite`.

Packing runs at a few hundred sites per second; the upload speed is what limits it (the 54 GB of the first 50,000 sites is about 9 GB packed: roughly 25 minutes at 50 Mbit/s).

## Storing the sites in Cloudflare R2

The first 50,000 sites are 54 GB in 6 million small files. R2 bills per request (a million uploads cost $4.50) and per GB stored (10 GB a month free, then $0.015 per GB), but nothing for downloads. So every site is one gzipped tar, which keeps the whole crawl inside or just above the free tier: about 100,000 uploads and around 10–15 GB.

### Setup, once

1. In the Cloudflare dashboard, enable R2 (this needs a payment method; there is no spending cap, so also set the alert in step 5).
2. Create a bucket, for example `css-selection-data`: Standard storage class (not Infrequent Access, which has no free tier and charges for reading), no public access, no custom domain.
3. R2 → Manage API tokens → Create API token with the permission **Object Read & Write** for **this bucket only**. Optionally give it an expiry and limit it to your IP address. Copy the Access Key ID and Secret Access Key; the secret is shown once.
4. Copy `.env.example` to `.env` in this folder and fill it in. `.env` is in `.gitignore`; `pnpm start` loads it.
5. Billing → Notifications: add a usage alert at a low amount, for example $2.

### What ends up in R2

```
<bucket>/
  sites/<hostname>.tar.gz             one per site: the files of its folder (1.css, ..., sources.json, result.json, meta.json)
  state/state-<time>.sqlite.gz        a copy of state.sqlite after every crawl and sync
```

Unpack a site with `mkdir site && tar -xzf <hostname>.tar.gz -C site`. The `folder` column in `state.sqlite` is `sites/<hostname>`, the key is that plus `.tar.gz`.

### Keeping it cheap

- Never copy `<dir>/sites` file by file (with `rclone`, `aws s3 sync` or the dashboard): that is 6 million uploads, about $28. Use `sync`.
- A crawl reads nothing from R2 on start: it only lists the keys (1,000 per request) and downloads an archive only for a site whose row has no result, which happens after a crash between upload and recording it.
- Check R2 → Metrics now and then: class A operations should stay well under a million a month.

## How it works

```mermaid
flowchart TD
  index[index.ts: commands and flags, citty] --> list[commands/list] & crawl[commands/crawl] & urls[commands/urls] & sync[commands/sync]
  list --> crux[list/crux: download, validate, parse]
  crux --> queue
  crawl --> pool[crawl/pool: N workers, shutdown, disk guard]
  pool --> queue[state/queue: SiteQueue, SQLite]
  pool --> siterun[crawl/site-run: one site, watchdog] --> browsers[crawl/browser-pool: Playwright]
  siterun --> scraper[packages/scraper]
  pool --> store[store/site-store: atomic site folders]
  pool --> r2store[store/r2-site-store: one archive per site] --> archive[store/archive: tar.gz] & r2[store/r2-client: S3 API, retries]
  sync --> archive & r2
  crawl --> reporter[ui/reporter: live dashboard or plain lines] --> dashboard[ui/dashboard: pure render] & region[ui/live-region: redraw in place]
  crawl --> reconcile[state/reconcile: folders to DB] --> queue & store
  urls --> siterun & store
```

- The site folders are the source of truth for finished sites; `state.sqlite` is the work queue and an index. A folder is written to a temporary name and renamed, so a crash never leaves a half-written site.
- One site can never stop the crawl: every site has its own browser context, a worker thread for the analysis (so slow CSS can be cut off) and a watchdog, and a timeout, crash, bad page or failing write is recorded as `failed` for that site only. After many failures in a row the crawl checks whether it can reach the internet (Cloudflare or Google): if so it goes on, since a run of slow or broken sites that sort together is no outage; if not the workers back off, up to 5 minutes between sites, until a site succeeds again. If the browser cannot start at all the crawl stops with an error, and the sites are not marked as failed.
- Claims on the queue are leases: a killed process leaves sites that become available again after a few minutes. On start, finished folders whose row was never updated are picked up from disk.
- Showing progress can never get in the way of the crawl: `crawl` hands the reporter plain numbers, and an error in the reporter is logged and ignored. `ui/dashboard.ts` is a pure function from numbers to lines, so it is tested without a terminal.
- Each module has one job and gets its collaborators passed in: only `state/db.ts` uses SQLite, only `store/` touches the `sites` folders, only `store/r2-client.ts` talks to R2, only `crawl/browser-pool.ts` uses Playwright.
- Both stores write the same files (`store/site-files.ts`), so a folder on disk and an archive in R2 hold the same bytes. The R2 client sends the SHA-256 of every upload, so R2 refuses bytes that got damaged on the way, and its errors never contain the credentials.

## Development

```sh
pnpm test
```
