import type { R2Usage } from '../store/r2-site-store.ts'
import type { Breakdown, QueueStats } from '../types.ts'
import {
	format_bytes,
	format_count,
	format_duration,
	format_percent,
	format_seconds,
	progress_bar,
	truncate,
} from './format.ts'
import type { ActiveSite } from './tracker.ts'

export type Style = 'bold' | 'dim' | 'green' | 'red' | 'yellow' | 'cyan'
export type Paint = (style: Style, text: string) => string

// A piece of a line: plain text, or text with a style
type Segment = string | readonly [Style, string]

export type DashboardView = {
	out: string
	concurrency: number
	elapsed_ms: number
	stats: QueueStats
	breakdown: Breakdown
	// Sites finished per second, undefined while it is still unknown
	rate?: number
	active: ActiveSite[]
	free_bytes?: number
	min_free_bytes: number
	// Set when the sites go to R2: shown instead of the data on disk
	r2?: R2Usage
	stopping: boolean
}

// R2 storage that costs nothing each month, and the price per GB above it
const R2_FREE_BYTES = 10 * 1024 ** 3
const R2_USD_PER_GB_MONTH = 0.015

export type RenderOptions = {
	// Lines never get wider than this
	width: number
	paint: Paint
	// How many of the sites that are being scraped to list
	max_active: number
}

const LABEL_WIDTH = 10
const MAX_REASONS = 4

const REASON_LABELS: Record<string, string> = {
	'robots.txt': 'robots.txt',
	'robots-meta': 'robots meta',
	too_large: 'too large',
}

function text_of(segment: Segment): string {
	return typeof segment === 'string' ? segment : segment[1]
}

// Fits segments in `width` characters, cutting the last one that does not fit
function fit(segments: Segment[], width: number, paint: Paint): string {
	let left = width
	let line = ''
	for (const segment of segments) {
		const text = truncate(text_of(segment), Math.max(0, left))
		left -= text.length
		line += typeof segment === 'string' ? text : paint(segment[0], text)
		if (left <= 0) {
			break
		}
	}
	return line
}

function reasons(counts: Record<string, number>, labels: Record<string, string> = {}): string {
	const sorted = Object.entries(counts)
		.filter(([, count]) => count > 0)
		.toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
	const shown = sorted
		.slice(0, MAX_REASONS)
		.map(
			([reason, count]) =>
				`${labels[reason] ?? reason.replaceAll('_', ' ')} ${format_count(count)}`,
		)
	const hidden = sorted.slice(MAX_REASONS).reduce((sum, [, count]) => sum + count, 0)
	if (hidden > 0) {
		shown.push(`other ${format_count(hidden)}`)
	}
	return shown.join(' · ')
}

// The reasons behind a count, or nothing when there are none
function why(counts: Record<string, number>, labels?: Record<string, string>): Segment {
	return Object.keys(counts).length > 0 ? ['dim', `   ${reasons(counts, labels)}`] : ''
}

// How long the sites that are left will take, or undefined while there is nothing to base it on
export function estimate_remaining_ms(view: DashboardView): number | undefined {
	const remaining = view.stats.pending + view.stats.claimed + view.stats.retry_now
	if (remaining === 0) {
		return 0
	}
	if (view.rate !== undefined && view.rate > 0) {
		return (remaining / view.rate) * 1000
	}
	const median = view.stats.median_duration_ms
	return median === undefined ? undefined : (remaining * median) / view.concurrency
}

// The live view of a crawl as lines of text. Pure: the same view gives the same lines.
export function render_dashboard(view: DashboardView, options: RenderOptions): string[] {
	const { paint } = options
	// One column short of the terminal: a line that fills the last column can wrap and break the redraw
	const width = Math.max(12, options.width - 1)
	const { stats, breakdown } = view
	const lines: string[] = []
	function row(label: string, ...segments: Segment[]) {
		lines.push(
			` ${paint('dim', label.padEnd(LABEL_WIDTH))}${fit(segments, width - 1 - LABEL_WIDTH, paint)}`.trimEnd(),
		)
	}

	const finished = stats.success + stats.skipped + stats.failed_final
	const ratio = stats.total === 0 ? 0 : finished / stats.total
	const retry_later = stats.failed - stats.failed_final - stats.retry_now
	const attempted = stats.success + stats.failed

	lines.push(
		fit(
			[
				' ',
				['bold', 'css-selection crawl'],
				['dim', ` · ${view.out} · running ${format_duration(view.elapsed_ms)}`],
			],
			width,
			paint,
		),
		'',
	)

	const bar_width = Math.max(10, Math.min(30, width - LABEL_WIDTH - 10))
	row('Progress', ['cyan', progress_bar(ratio, bar_width)], `  ${format_percent(ratio)}`)
	row('', ['dim', `${format_count(finished)} of ${format_count(stats.total)} sites`])

	const retrying =
		stats.retry_now > 0 ? ` · ${format_count(stats.retry_now)} failed sites to retry` : ''
	const waiting = retry_later > 0 ? ` · ${format_count(retry_later)} to retry in the next run` : ''
	row('Active', `${view.active.length} scraping now`, ['dim', retrying + waiting])
	const eta = estimate_remaining_ms(view)
	row(
		'Speed',
		view.rate === undefined ? 'measuring…' : `${view.rate.toFixed(view.rate < 10 ? 1 : 0)} sites/s`,
		stats.median_duration_ms === undefined
			? ''
			: ` · median ${format_seconds(stats.median_duration_ms)}`,
		` · ETA ${eta === undefined ? '?' : format_duration(eta)}`,
	)
	lines.push('')

	const digits = format_count(Math.max(stats.success, stats.skipped, stats.failed)).length
	function count(n: number) {
		return format_count(n).padStart(digits)
	}
	row(
		'Results',
		['green', '✔'],
		` ${count(stats.success)} scraped`,
		attempted > 0 ? ['dim', `   ${format_percent(stats.success / attempted)} success`] : '',
	)
	row(
		'',
		['yellow', '○'],
		` ${count(stats.skipped)} skipped`,
		why(breakdown.skipped, REASON_LABELS),
	)
	row('', ['red', '✖'], ` ${count(stats.failed)} ${'failed'.padEnd(7)}`, why(breakdown.failed))
	lines.push('')

	const low_disk = view.free_bytes !== undefined && view.free_bytes < view.min_free_bytes * 2
	function free_disk(label: string) {
		row(
			label,
			[low_disk ? 'yellow' : 'dim', `${format_bytes(view.free_bytes ?? 0)} free`],
			['dim', ` (stops below ${format_bytes(view.min_free_bytes)})`],
		)
	}
	if (view.r2) {
		const { r2 } = view
		const tier =
			r2.stored_bytes <= R2_FREE_BYTES
				? ([
						'dim',
						` · ${format_bytes(R2_FREE_BYTES - r2.stored_bytes)} left of the free 10 GB`,
					] as const)
				: ([
						'yellow',
						` · above the free 10 GB: ~$${(((r2.stored_bytes - R2_FREE_BYTES) / 1024 ** 3) * R2_USD_PER_GB_MONTH).toFixed(2)}/month`,
					] as const)
		row(
			'R2',
			`${format_bytes(r2.stored_bytes)} stored`,
			['dim', ` · ${format_count(r2.sites)} sites`],
			tier,
		)
		row(
			'',
			['dim', `${format_bytes(r2.uploaded_bytes)} uploaded this run`],
			r2.uploaded_bytes > 0
				? ['dim', ` · ${(r2.raw_bytes / r2.uploaded_bytes).toFixed(1)}× smaller than unpacked`]
				: '',
		)
		// The database and the browser still need the disk: only worth a line when it runs out
		if (low_disk) {
			free_disk('Disk')
		}
	} else {
		const average =
			stats.success > 0 ? ` · avg ${format_bytes(stats.disk_bytes / stats.success)}/site` : ''
		row('Disk', `${format_bytes(stats.disk_bytes)} written`, ['dim', average])
		if (view.free_bytes !== undefined) {
			free_disk('')
		}
	}

	if (view.active.length > 0) {
		lines.push('', fit([' ', ['dim', 'Scraping now']], width, paint))
		const shown = view.active.slice(0, options.max_active)
		const name_width = Math.min(Math.max(...shown.map((site) => site.origin.length)), width - 12)
		for (const site of shown) {
			lines.push(
				fit(
					[
						'   ',
						truncate(site.origin, name_width).padEnd(name_width),
						['dim', `  ${format_seconds(site.elapsed_ms)}`],
					],
					width,
					paint,
				),
			)
		}
		if (view.active.length > shown.length) {
			lines.push(
				fit(['   ', ['dim', `… and ${view.active.length - shown.length} more`]], width, paint),
			)
		}
	}

	lines.push(
		'',
		fit(
			[
				' ',
				view.stopping
					? [
							'yellow',
							'Stopping: finishing the sites that are running. Ctrl-C again stops right now.',
						]
					: ['dim', 'Ctrl-C stops after the running sites. Run the command again to continue.'],
			],
			width,
			paint,
		),
	)
	return lines
}
