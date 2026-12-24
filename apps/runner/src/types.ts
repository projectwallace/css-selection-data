import type { CSSSource } from '@projectwallace/css-selection-scraper'

type SiteStatus = 'success' | 'skipped' | 'failed'

// A site that is waiting to be scraped, as handed out by the queue
export type Site = {
	origin: string
	rank: number
}

// What we know about one scraped site. Written to `meta.json` and indexed in the DB.
export type SiteMeta = {
	origin: string
	rank: number
	status: SiteStatus
	http_status?: number
	skip_reason?: string
	error?: string
	duration_ms: number
	scraped_at: string
	css_bytes: number
	stylesheet_count: number
	line_coverage_ratio?: number
	byte_coverage_ratio?: number
	// Size of the CSS, `sources.json` and `result.json` in the site folder
	disk_bytes?: number
	// Relative to the output folder
	folder: string
}

// The files of a successful scrape. Skipped and failed sites only have a `meta`.
type SiteFiles = {
	sources: CSSSource[]
	// Already serialized `{ analysis, coverage }`
	result_json: string
}

export type Outcome = {
	meta: SiteMeta
	files?: SiteFiles
}

// A site as it stands in the list file: `position` is its place in the file, so sites with the same rank keep the
// order of the file
export type ListEntry = Site & { position?: number }

export type QueueStats = {
	total: number
	pending: number
	claimed: number
	success: number
	skipped: number
	failed: number
	// Failed sites that ran out of attempts
	failed_final: number
	// Failed sites this run still retries: the ones that failed before it started (the rest wait for the next run)
	retry_now: number
	median_duration_ms?: number
	// Size of the files of all sites (sites scraped before this was measured count as zero)
	disk_bytes: number
}

// Why sites were skipped or failed, with how many of each
export type Breakdown = {
	skipped: Record<string, number>
	failed: Record<string, number>
}
