import { site_folder } from '../store/layout.ts'
import type { Outcome, Site, SiteMeta } from '../types.ts'

const MAX_ERROR_LENGTH = 300

// Playwright errors carry a long call log: the first line says what happened
export function error_message(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error)
	return message.split('\n')[0]!.slice(0, MAX_ERROR_LENGTH) || 'unknown error'
}

// Origins that are no http(s) URL (a data: URL has the origin 'null') get no folder
function folder_of(origin: string): string {
	try {
		return site_folder(origin)
	} catch {
		return ''
	}
}

export function base_meta(site: Site, started: number, now: number): SiteMeta {
	return {
		origin: site.origin,
		rank: site.rank,
		status: 'failed',
		duration_ms: Math.max(0, now - started),
		scraped_at: new Date(now).toISOString(),
		css_bytes: 0,
		stylesheet_count: 0,
		folder: folder_of(site.origin),
	}
}

export function failed_outcome(
	site: Site,
	error: unknown,
	started = Date.now(),
	now = Date.now(),
): Outcome {
	return {
		meta: { ...base_meta(site, started, now), status: 'failed', error: error_message(error) },
	}
}
