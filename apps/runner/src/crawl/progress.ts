import type { QueueStats } from '../types.ts'

function format_duration(ms: number): string {
	const minutes = Math.round(ms / 60_000)
	if (minutes < 1) {
		return '<1m'
	}
	if (minutes < 60) {
		return `${minutes}m`
	}
	const hours = Math.floor(minutes / 60)
	return hours < 48
		? `${hours}h${String(minutes % 60).padStart(2, '0')}m`
		: `${Math.round(hours / 24)}d`
}

// One line that says the crawl is alive and how long it will take
export function format_progress(stats: QueueStats, concurrency: number): string {
	const done = stats.success + stats.skipped
	const retry_later = stats.failed - stats.failed_final - stats.retry_now
	const remaining = stats.pending + stats.claimed + stats.retry_now
	const median = stats.median_duration_ms
	const eta = median === undefined ? '?' : format_duration((remaining * median) / concurrency)
	return [
		`done ${done}/${stats.total}`,
		`(${stats.success} scraped, ${stats.skipped} skipped)`,
		`failed ${stats.failed_final}`,
		stats.retry_now > 0 ? `retrying ${stats.retry_now}` : undefined,
		retry_later > 0 ? `retry-later ${retry_later}` : undefined,
		`pending ${stats.pending}`,
		`median ${median === undefined ? '?' : `${(median / 1000).toFixed(1)}s`}`,
		`ETA ${eta}`,
	]
		.filter(Boolean)
		.join(' · ')
}
