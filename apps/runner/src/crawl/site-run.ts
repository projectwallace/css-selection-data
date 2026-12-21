import {
	is_skipped,
	scrape,
	type ScrapeResult,
	type SkippedResult,
} from '@projectwallace/css-selection-scraper'
import type { Page } from 'playwright'
import type { Outcome, Site } from '../types.ts'
import { InfraError } from './infra-error.ts'
import { base_meta, failed_outcome } from './outcomes.ts'

// A fresh page for one site. Closing it must also drop everything the site left behind (cookies, workers, ...).
export type PageSession = { page: Page; close(): Promise<void> }
export interface PageSource {
	open(): Promise<PageSession>
}

export type Limits = {
	site_timeout_ms: number
	max_site_bytes: number
}

export type ScrapeFn = (
	page: Page,
	url: string,
	options: { signal: AbortSignal },
) => Promise<ScrapeResult | SkippedResult>

const CLOSE_TIMEOUT_MS = 10_000

function race_timeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: NodeJS.Timeout
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(message)), ms)
	})
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function close_quietly(session: PageSession): Promise<void> {
	// A page that hangs on close must not hang the worker
	await race_timeout(session.close(), CLOSE_TIMEOUT_MS, 'close timed out').catch(() => {})
}

// Scrapes one site and says what happened. Never throws for a problem with the site: timeouts, crashes,
// broken pages and oversized results all come back as an Outcome. It does not touch the queue or the disk.
// It only throws an InfraError, when no page can be opened at all.
export async function run_site(
	site: Site,
	pages: PageSource,
	limits: Limits,
	// `url` is the page to scrape: the origin's homepage unless told otherwise
	{ scrape_fn = scrape, url = `${site.origin}/` }: { scrape_fn?: ScrapeFn; url?: string } = {},
): Promise<Outcome> {
	const started = Date.now()
	let session: PageSession
	try {
		session = await pages.open()
	} catch (error) {
		throw new InfraError(
			`Could not open a page: ${error instanceof Error ? error.message : error}`,
			{
				cause: error,
			},
		)
	}
	const controller = new AbortController()
	try {
		const scraping = scrape_fn(session.page, url, { signal: controller.signal })
		// If the watchdog wins, this promise rejects later (when the page is closed): that is expected
		scraping.catch(() => {})
		const result = await race_timeout(
			scraping,
			limits.site_timeout_ms,
			`timed out after ${Math.round(limits.site_timeout_ms / 1000)}s`,
		)
		const meta = base_meta(site, started, Date.now())

		if (is_skipped(result)) {
			return {
				meta: {
					...meta,
					status: 'skipped',
					skip_reason: result.skip_reason,
					http_status: result.http_status,
				},
			}
		}

		const css_bytes = result.sources.reduce((sum, source) => sum + Buffer.byteLength(source.css), 0)
		const result_json = JSON.stringify({ analysis: result.analysis, coverage: result.coverage })
		if (css_bytes + Buffer.byteLength(result_json) > limits.max_site_bytes) {
			return {
				meta: {
					...meta,
					status: 'skipped',
					skip_reason: 'too_large',
					http_status: result.http_status,
					css_bytes,
				},
			}
		}
		return {
			meta: {
				...meta,
				status: 'success',
				http_status: result.http_status,
				css_bytes,
				stylesheet_count: result.sources.length,
				line_coverage_ratio: result.coverage.line_coverage_ratio,
				byte_coverage_ratio: result.coverage.byte_coverage_ratio,
			},
			files: { sources: result.sources, result_json },
		}
	} catch (error) {
		return failed_outcome(site, error, started)
	} finally {
		// Kills the analysis if it is still busy
		controller.abort()
		await close_quietly(session)
	}
}
