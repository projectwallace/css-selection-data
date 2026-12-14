import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { create_browser_pool, type BrowserPool } from '../crawl/browser-pool.ts'
import { create_disk_guard } from '../crawl/disk-guard.ts'
import { run_pool, type PoolResult } from '../crawl/pool.ts'
import { format_progress } from '../crawl/progress.ts'
import { run_site } from '../crawl/site-run.ts'
import { sleep } from '../sleep.ts'
import { open_db } from '../state/db.ts'
import { create_queue, type SiteQueue } from '../state/queue.ts'
import { reconcile } from '../state/reconcile.ts'
import { create_site_store } from '../store/site-store.ts'

export type CrawlOptions = {
	out: string
	concurrency: number
	limit?: number
	min_free_gb: number
	site_timeout_s: number
	max_site_mb: number
	signal: AbortSignal
	log: (message: string) => void
	progress_interval_ms?: number
	// Only for tests
	browsers?: BrowserPool
}

function report_progress(log: (message: string) => void, queue: SiteQueue, concurrency: number) {
	log(format_progress(queue.stats(), concurrency))
}

// Works down the list until it is empty, the disk is nearly full, or it is stopped. Start it again any time to continue.
export async function crawl_command(options: CrawlOptions): Promise<PoolResult> {
	const { out, log } = options
	await mkdir(out, { recursive: true })
	const db = open_db(join(out, 'state.sqlite'))
	const browsers = options.browsers ?? create_browser_pool()
	let timer: NodeJS.Timeout | undefined
	try {
		const site_timeout_ms = options.site_timeout_s * 1000
		const queue = create_queue(db, {
			// Longer than any site can take, so a live claim is never taken over
			lease_ms: Math.max(5 * 60_000, 3 * site_timeout_ms),
			// Failed sites are retried by the next run, not by this one
			retry_before: Date.now(),
		})
		if (queue.stats().total === 0) {
			throw new Error(`No sites to scrape in ${out}: run the \`list\` command first`)
		}
		const store = create_site_store(out)
		const { adopted, cleaned } = await reconcile(queue, store)
		if (adopted > 0 || cleaned > 0) {
			log(`Recovered ${adopted} finished sites from disk, removed ${cleaned} unfinished folders`)
		}

		report_progress(log, queue, options.concurrency)
		timer = setInterval(
			() => report_progress(log, queue, options.concurrency),
			options.progress_interval_ms ?? 30_000,
		)

		const limits = { site_timeout_ms, max_site_bytes: options.max_site_mb * 1024 * 1024 }
		const result = await run_pool({
			queue,
			store,
			run_site: (site) => run_site(site, browsers, limits),
			disk: create_disk_guard({ path: out, min_free_bytes: options.min_free_gb * 1024 ** 3 }),
			concurrency: options.concurrency,
			signal: options.signal,
			...(options.limit === undefined ? {} : { limit: options.limit }),
			log,
			on_stall: () => browsers.restart(),
		})
		report_progress(log, queue, options.concurrency)
		log(
			`Stopped: ${result.reason}${result.message ? ` (${result.message})` : ''}, ${result.processed} sites this run`,
		)
		return result
	} finally {
		clearInterval(timer)
		// A browser that hangs on close must not keep the process alive
		await Promise.race([browsers.close(), sleep(10_000)])
		db.close()
	}
}
