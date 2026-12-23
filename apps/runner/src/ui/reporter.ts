import { intro, note, outro } from '@clack/prompts'
import type { Writable } from 'node:stream'
import { styleText } from 'node:util'
import type { PoolResult } from '../crawl/pool.ts'
import { format_progress } from '../crawl/progress.ts'
import type { Breakdown, QueueStats } from '../types.ts'
import { render_dashboard, type DashboardView, type Paint, type Style } from './dashboard.ts'
import { format_bytes, format_count, format_duration, format_percent } from './format.ts'
import { create_live_region } from './live-region.ts'

export type RunSummary = {
	reason: PoolResult['reason']
	message?: string
	// Sites finished by this run
	processed: number
	elapsed_ms: number
	stats: QueueStats
	breakdown: Breakdown
}

// Where a crawl reports to: a live dashboard in a terminal, plain lines everywhere else
export interface Reporter {
	// How often `update` wants to be called
	interval_ms: number
	start(info: { out: string; concurrency: number }): void
	update(view: DashboardView): void
	log(message: string): void
	stop(summary: RunSummary): void
	// Leaves the terminal as it was, also when the crawl did not end well. Safe to call more than once.
	close(): void
}

type ReporterStream = {
	write(text: string): unknown
	isTTY?: boolean
	columns?: number
	rows?: number
}

export type ReporterOptions = {
	stream: ReporterStream
	// Defaults to what the stream and the environment say
	live?: boolean
	color?: boolean
	now?: () => Date
}

const LIVE_INTERVAL_MS = 1_000
const PLAIN_INTERVAL_MS = 30_000

function stop_text(summary: RunSummary): string {
	const { stats } = summary
	const retry_later = stats.failed - stats.failed_final
	switch (summary.reason) {
		case 'drained':
			return retry_later > 0
				? `Every site on the list is done. Run the command again to retry ${format_count(retry_later)} failed sites.`
				: 'Every site on the list is done.'
		case 'limit':
			return 'Stopped at --limit. Run the command again to continue.'
		case 'disk':
			return 'Stopped: free disk space is below the floor. Free up space and run the command again.'
		case 'store':
			return `Stopped: could not write to the store (${summary.message ?? 'unknown error'}). Run the command again to continue.`
		case 'aborted':
			return 'Stopped. Run the command again to continue.'
		case 'infra':
			return `Stopped: ${summary.message ?? 'something is wrong with the browser or the database'}`
	}
}

function summary_lines(summary: RunSummary): string[] {
	const { stats } = summary
	const attempted = stats.success + stats.failed
	const success = attempted > 0 ? ` (${format_percent(stats.success / attempted)} success)` : ''
	return [
		`This run   ${format_count(summary.processed)} sites in ${format_duration(summary.elapsed_ms)}`,
		`Scraped    ${format_count(stats.success)}${success}`,
		`Skipped    ${format_count(stats.skipped)}`,
		`Failed     ${format_count(stats.failed)}`,
		`Pending    ${format_count(stats.pending)}`,
		`Data       ${format_bytes(stats.disk_bytes)}`,
	]
}

function plain_reporter(options: ReporterOptions): Reporter {
	const { stream } = options
	function line(text: string) {
		stream.write(`${text}\n`)
	}
	let concurrency = 1
	return {
		interval_ms: PLAIN_INTERVAL_MS,
		start(info) {
			concurrency = info.concurrency
			line(`Crawling into ${info.out} with ${info.concurrency} workers`)
		},
		update(view) {
			line(format_progress(view.stats, concurrency))
		},
		log: line,
		close() {},
		stop(summary) {
			line(format_progress(summary.stats, concurrency))
			line(
				`Stopped: ${summary.reason}${summary.message ? ` (${summary.message})` : ''}, ${summary.processed} sites this run`,
			)
		},
	}
}

function live_reporter(options: ReporterOptions): Reporter {
	const { stream } = options
	const output = stream as unknown as Writable
	const region = create_live_region(stream)
	const now = options.now ?? (() => new Date())
	const paint: Paint =
		options.color === false
			? (_style, text) => text
			: (style: Style, text) => styleText(style, text, { stream: output })

	// A killed process must not leave the terminal without a cursor
	process.once('exit', () => stream.write('\u001B[?25h'))

	return {
		interval_ms: LIVE_INTERVAL_MS,
		start(info) {
			intro('css-selection crawl', { output })
			stream.write(`\n${paint('dim', `Writing to ${info.out}`)}\n\n`)
		},
		update(view) {
			// Keeps the block shorter than the terminal, so redrawing never scrolls
			const fixed = 19
			const max_active = Math.max(0, Math.min(10, region.height() - fixed))
			region.render(render_dashboard(view, { width: region.width(), paint, max_active }))
		},
		log(message) {
			const time = now().toLocaleTimeString('en-GB')
			region.print(`${paint('dim', time)} ${message}`)
		},
		close() {
			region.close()
		},
		stop(summary) {
			region.close()
			note(summary_lines(summary).join('\n'), 'Summary', { output })
			outro(stop_text(summary), { output })
		},
	}
}

export function create_reporter(options: ReporterOptions): Reporter {
	const live = options.live ?? (options.stream.isTTY === true && process.env.TERM !== 'dumb')
	return live ? live_reporter(options) : plain_reporter(options)
}
