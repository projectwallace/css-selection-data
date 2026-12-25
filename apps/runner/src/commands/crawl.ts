import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { create_browser_pool, type BrowserPool } from '../crawl/browser-pool.ts'
import { create_disk_guard, free_disk_bytes } from '../crawl/disk-guard.ts'
import { network_ok } from '../crawl/network.ts'
import { error_message } from '../crawl/outcomes.ts'
import { run_pool, type PoolResult } from '../crawl/pool.ts'
import { run_site } from '../crawl/site-run.ts'
import { sleep } from '../sleep.ts'
import { open_db } from '../state/db.ts'
import { create_queue, type SiteQueue } from '../state/queue.ts'
import { reconcile } from '../state/reconcile.ts'
import type { R2Client } from '../store/r2-client.ts'
import { create_r2_site_store, type R2Usage } from '../store/r2-site-store.ts'
import { create_site_store } from '../store/site-store.ts'
import { snapshot_db } from '../store/snapshot.ts'
import { format_bytes } from '../ui/format.ts'
import type { Breakdown, QueueStats } from '../types.ts'
import { create_tracker, type Tracker } from '../ui/tracker.ts'
import type { Reporter } from '../ui/reporter.ts'

export type CrawlOptions = {
	out: string
	concurrency: number
	limit?: number
	min_free_gb: number
	site_timeout_s: number
	max_site_mb: number
	// Scrape sites that failed in an earlier run again (default true)
	retry?: boolean
	signal: AbortSignal
	reporter: Reporter
	// Write the sites to this R2 bucket instead of `<out>/sites`. The list and the database stay in `out`, and a
	// copy of the database goes to the bucket when the crawl stops.
	r2?: R2Client
	// Only for tests
	browsers?: BrowserPool
}

// `{ key: value }` when there is a value, so optional properties never hold `undefined`
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
	return value === undefined ? {} : ({ [key]: value } as { [P in K]: V })
}

// Counting the whole table is too much work to do every second
const DB_REFRESH_MS = 2_000

type ReportDeps = {
	queue: SiteQueue
	tracker: Tracker
	options: CrawlOptions
	min_free_bytes: number
	// What is in the bucket, when the sites go to R2
	r2_usage?: () => R2Usage
}

// Shows how the crawl is going. Reporting is nice to have: whatever goes wrong in it must never get in the way
// of the crawl, and a slow report is skipped, not queued up.
function create_report({ queue, tracker, options, min_free_bytes, r2_usage }: ReportDeps) {
	const { out, reporter } = options
	let counts: { stats: QueueStats; breakdown: Breakdown; at: number } | undefined
	let reporting = false
	return async () => {
		if (reporting) {
			return
		}
		reporting = true
		try {
			if (!counts || Date.now() - counts.at >= DB_REFRESH_MS) {
				counts = { stats: queue.stats(), breakdown: queue.breakdown(), at: Date.now() }
			}
			const rate = tracker.rate()
			reporter.update({
				out,
				concurrency: options.concurrency,
				elapsed_ms: tracker.elapsed_ms(),
				stats: counts.stats,
				breakdown: counts.breakdown,
				...(rate === undefined ? {} : { rate }),
				active: tracker.active(),
				...optional('free_bytes', await free_disk_bytes(out)),
				min_free_bytes,
				...optional('r2', r2_usage?.()),
				stopping: options.signal.aborted,
			})
		} catch (error) {
			reporter.log(`could not show progress: ${error_message(error)}`)
		} finally {
			reporting = false
		}
	}
}

// Works down the list until it is empty, the disk is nearly full, or it is stopped. Start it again any time to continue.
export async function crawl_command(options: CrawlOptions): Promise<PoolResult> {
	const { out, reporter } = options
	function log(message: string) {
		reporter.log(message)
	}
	await mkdir(out, { recursive: true })
	const db = open_db(join(out, 'state.sqlite'))
	const browsers = options.browsers ?? create_browser_pool()
	let timer: NodeJS.Timeout | undefined
	try {
		const site_timeout_ms = options.site_timeout_s * 1000
		const queue = create_queue(db, {
			// Longer than any site can take, so a live claim is never taken over
			lease_ms: Math.max(5 * 60_000, 3 * site_timeout_ms),
			// Failed sites are retried by the next run, not by this one. No site failed before 0: that retries none.
			retry_before: options.retry === false ? 0 : Date.now(),
		})
		if (queue.stats().total === 0) {
			throw new Error(`No sites to scrape in ${out}: run the \`list\` command first`)
		}
		const r2_store = options.r2 ? create_r2_site_store(options.r2) : undefined
		const store = r2_store ?? create_site_store(out)
		const { adopted, cleaned } = await reconcile(queue, store)
		if (adopted > 0 || cleaned > 0) {
			log(
				`Recovered ${adopted} finished sites from the store, removed ${cleaned} unfinished folders`,
			)
		}

		const min_free_bytes = options.min_free_gb * 1024 ** 3
		const tracker = create_tracker()
		const report = create_report({
			queue,
			tracker,
			options,
			min_free_bytes,
			...optional('r2_usage', r2_store?.usage),
		})
		reporter.start({ out, concurrency: options.concurrency })
		await report()
		timer = setInterval(() => void report(), reporter.interval_ms)

		const limits = { site_timeout_ms, max_site_bytes: options.max_site_mb * 1024 * 1024 }
		const result = await run_pool({
			queue,
			store,
			run_site: (site) => run_site(site, browsers, limits),
			disk: create_disk_guard({ path: out, min_free_bytes }),
			concurrency: options.concurrency,
			signal: options.signal,
			...(options.limit === undefined ? {} : { limit: options.limit }),
			log,
			on_start: (site) => tracker.start(site.origin),
			on_end: (site) => tracker.end(site.origin),
			on_done: () => tracker.finish(),
			on_stall: () => browsers.restart(),
			network_ok: () => network_ok(),
		})
		// The last sites may have finished after the last refresh
		clearInterval(timer)
		await report()
		if (options.r2) {
			// Best effort: the database is still on disk, and the next run makes a new snapshot
			try {
				const { key, bytes } = await snapshot_db(db, options.r2)
				log(`Saved a copy of the database to R2: ${key} (${format_bytes(bytes)})`)
			} catch (error) {
				log(`could not save a copy of the database to R2: ${error_message(error)}`)
			}
		}
		clearInterval(timer)
		reporter.stop({
			reason: result.reason,
			...optional('message', result.message),
			processed: result.processed,
			elapsed_ms: tracker.elapsed_ms(),
			stats: queue.stats(),
			breakdown: queue.breakdown(),
		})
		return result
	} finally {
		clearInterval(timer)
		reporter.close()
		// A browser that hangs on close must not keep the process alive
		await Promise.race([browsers.close(), sleep(10_000)])
		db.close()
	}
}
