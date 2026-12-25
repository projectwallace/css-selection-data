import { PassThrough } from 'node:stream'
import { expect, test } from 'vitest'
import type { DashboardView } from './dashboard.ts'
import { create_reporter, type RunSummary } from './reporter.ts'

const stats = {
	total: 100,
	pending: 60,
	claimed: 2,
	success: 30,
	skipped: 5,
	failed: 3,
	failed_final: 1,
	retry_now: 0,
	median_duration_ms: 1500,
	disk_bytes: 5 * 1024 ** 2,
}

const view: DashboardView = {
	out: './data',
	concurrency: 2,
	elapsed_ms: 90_000,
	stats,
	breakdown: { skipped: { 'robots.txt': 5 }, failed: { timeout: 3 } },
	rate: 2,
	active: [{ origin: 'https://a.test', elapsed_ms: 1000 }],
	min_free_bytes: 0,
	stopping: false,
}

const summary: RunSummary = {
	reason: 'aborted',
	processed: 12,
	elapsed_ms: 90_000,
	stats,
	breakdown: view.breakdown,
}

function fake_stream(isTTY: boolean) {
	const stream = Object.assign(new PassThrough(), { isTTY, columns: 80, rows: 30 })
	let text = ''
	stream.on('data', (chunk: Buffer) => (text += chunk.toString()))
	return { stream, text: () => text }
}

test('without a terminal it writes one plain line per update, and a line at the end', () => {
	const { stream, text } = fake_stream(false)
	const reporter = create_reporter({ stream })
	expect(reporter.interval_ms).toBe(30_000)
	reporter.start({ out: './data', concurrency: 2 })
	reporter.update(view)
	reporter.log('something happened')
	reporter.stop(summary)
	expect(text().split('\n')).toEqual([
		'Crawling into ./data with 2 workers',
		'done 35/100 · (30 scraped, 5 skipped) · failed 1 · retry-later 2 · pending 60 · median 1.5s · ETA 1m',
		'something happened',
		'done 35/100 · (30 scraped, 5 skipped) · failed 1 · retry-later 2 · pending 60 · median 1.5s · ETA 1m',
		'Stopped: aborted, 12 sites this run',
		'',
	])
	expect(text()).not.toContain('\u001B')
})

test('in a terminal it redraws a dashboard, prints logs above it and ends with a summary', () => {
	const { stream, text } = fake_stream(true)
	const reporter = create_reporter({
		stream,
		color: false,
		now: () => new Date('2026-01-01T12:34:56'),
	})
	expect(reporter.interval_ms).toBe(1_000)
	reporter.start({ out: './data', concurrency: 2 })
	reporter.update(view)
	reporter.log('something happened')
	reporter.update(view)
	reporter.stop(summary)

	const output = text()
	expect(output).toContain('css-selection crawl')
	expect(output).toContain('Progress')
	expect(output).toContain('36 of 100 sites')
	expect(output).toContain('12:34:56 something happened')
	// The block is replaced in place, and the cursor is hidden while it is drawn and shown again at the end
	expect(output).toContain('\u001B[?25l')
	expect(output.lastIndexOf('\u001B[?25h')).toBeGreaterThan(output.lastIndexOf('Progress'))
	expect(output).toContain('Summary')
	expect(output).toContain('Stopped. Run the command again to continue.')
})

test('the summary says why the crawl stopped and what to do next', () => {
	const stops = [
		['drained', 'Every site on the list is done. Run the command again to retry 2 failed sites.'],
		['limit', 'Stopped at --limit'],
		['disk', 'free disk space is below the floor'],
		['infra', 'Stopped: the browser would not start'],
	] as const
	for (const [reason, expected] of stops) {
		const { stream, text } = fake_stream(true)
		const reporter = create_reporter({ stream, color: false })
		reporter.stop({ ...summary, reason, message: 'the browser would not start' })
		expect(text()).toContain(expected)
	}
})

test('closing gives the terminal back, also without a summary', () => {
	const { stream, text } = fake_stream(true)
	const reporter = create_reporter({ stream, color: false })
	reporter.update(view)
	reporter.close()
	reporter.close()
	expect(text().endsWith('\u001B[?25h')).toBe(true)
})

test('a terminal can be told to stay plain', () => {
	const { stream } = fake_stream(true)
	expect(create_reporter({ stream, live: false }).interval_ms).toBe(30_000)
})
