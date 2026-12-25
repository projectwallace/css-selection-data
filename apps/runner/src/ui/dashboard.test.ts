import { expect, test } from 'vitest'
import { estimate_remaining_ms, render_dashboard, type DashboardView } from './dashboard.ts'

const GB = 1024 ** 3

const view: DashboardView = {
	out: './data',
	concurrency: 4,
	elapsed_ms: (2 * 60 + 14) * 60_000,
	stats: {
		total: 100_000,
		pending: 61_000,
		claimed: 4,
		success: 34_102,
		skipped: 3_311,
		failed: 813,
		failed_final: 801,
		retry_now: 0,
		median_duration_ms: 900,
		disk_bytes: 18.4 * GB,
	},
	breakdown: {
		skipped: { 'robots.txt': 2904, 'robots-meta': 301, too_large: 106 },
		failed: { timeout: 412, dns: 233, other: 168 },
	},
	rate: 7.3,
	active: [
		{ origin: 'https://example.com', elapsed_ms: 2100 },
		{ origin: 'https://www.example.org', elapsed_ms: 800 },
	],
	free_bytes: 212 * GB,
	min_free_bytes: 10 * GB,
	stopping: false,
}

function render(overrides: Partial<DashboardView> = {}, width = 100, max_active = 6) {
	return render_dashboard(
		{ ...view, ...overrides },
		{ width, paint: (_style, text) => text, max_active },
	)
}

test('shows progress, speed, results, disk and the sites being scraped', () => {
	expect(render().join('\n')).toBe(
		[
			' css-selection crawl · ./data · running 2h 14m',
			'',
			' Progress  ███████████░░░░░░░░░░░░░░░░░░░  38.2%',
			'           38,214 of 100,000 sites',
			' Active    2 scraping now · 12 to retry in the next run',
			' Speed     7.3 sites/s · median 0.9s · ETA 2h 19m',
			'',
			' Results   ✔ 34,102 scraped   97.7% success',
			'           ○  3,311 skipped   robots.txt 2,904 · robots meta 301 · too large 106',
			'           ✖    813 failed    timeout 412 · dns 233 · other 168',
			'',
			' Disk      18.4 GB written · avg 566 KB/site',
			'           212 GB free (stops below 10 GB)',
			'',
			' Scraping now',
			'   https://example.com      2.1s',
			'   https://www.example.org  0.8s',
			'',
			' Ctrl-C stops after the running sites. Run the command again to continue.',
		].join('\n'),
	)
})

test('progress counts sites that are finished for good, not the ones that will be retried', () => {
	const lines = render({
		stats: { ...view.stats, success: 10, skipped: 5, failed: 20, failed_final: 5 },
	})
	expect(lines[3]).toContain('20 of 100,000 sites')
})

test('never draws a line wider than the terminal', () => {
	for (const width of [20, 40, 60, 80]) {
		for (const line of render({}, width)) {
			expect(line.length).toBeLessThan(width)
		}
	}
})

test('lists at most max_active sites and says how many more there are', () => {
	const active = Array.from({ length: 5 }, (_, i) => ({
		origin: `https://site${i}.test`,
		elapsed_ms: 1000,
	}))
	const lines = render({ active }, 100, 2)
	expect(lines.filter((line) => line.startsWith('   https://'))).toHaveLength(2)
	expect(lines).toContain('   … and 3 more')
	expect(render({ active: [] }).join('\n')).not.toContain('Scraping now')
})

test('says the speed is not known yet, and has no success rate before any site is done', () => {
	const lines = render({
		rate: undefined,
		stats: { ...view.stats, success: 0, failed: 0, failed_final: 0, median_duration_ms: undefined },
	}).join('\n')
	expect(lines).toContain('measuring… · ETA ?')
	expect(lines).not.toContain('% success')
})

test('warns when the crawl is being stopped', () => {
	expect(render({ stopping: true }).at(-1)).toContain(
		'Stopping: finishing the sites that are running',
	)
})

test('groups the reasons beyond the fourth as other', () => {
	const failed = { a: 5, b: 4, c: 3, d: 2, e: 1, f: 1 }
	expect(render({ breakdown: { skipped: {}, failed } }).join('\n')).toContain(
		'a 5 · b 4 · c 3 · d 2 · other 2',
	)
})

test('estimates the time left from the rate, or from the median before there is one', () => {
	expect(estimate_remaining_ms(view)).toBeCloseTo((61_004 / 7.3) * 1000)
	expect(estimate_remaining_ms({ ...view, rate: undefined })).toBe((61_004 * 900) / 4)
	expect(
		estimate_remaining_ms({
			...view,
			rate: undefined,
			stats: { ...view.stats, median_duration_ms: undefined },
		}),
	).toBeUndefined()
	expect(estimate_remaining_ms({ ...view, stats: { ...view.stats, pending: 0, claimed: 0 } })).toBe(
		0,
	)
})

test('counts the failed sites this run retries as work left, and tells them apart from the next run', () => {
	const retrying = {
		...view,
		stats: {
			...view.stats,
			pending: 0,
			claimed: 4,
			failed: 8_351,
			failed_final: 448,
			retry_now: 7_890,
		},
	}
	expect(estimate_remaining_ms(retrying)).toBeCloseTo((7_894 / 7.3) * 1000)
	expect(render(retrying)).toContain(
		' Active    2 scraping now · 7,890 failed sites to retry · 13 to retry in the next run',
	)
})

test('with R2, shows the bucket and the free tier instead of the disk', () => {
	const r2 = {
		stored_bytes: 7.2 * GB,
		sites: 66_680,
		uploads: 120,
		uploaded_bytes: 15 * 1024 ** 2,
		raw_bytes: 120 * 1024 ** 2,
	}
	const lines = render({ r2 })
	expect(lines).toContain(' R2        7.2 GB stored · 66,680 sites · 2.8 GB left of the free 10 GB')
	expect(lines).toContain('           15 MB uploaded this run · 8.0× smaller than unpacked')
	expect(lines.join('\n')).not.toMatch(/Disk|free \(stops/)
})

test('with R2, shows what storage above the free tier costs, and the disk only when it runs low', () => {
	const r2 = { stored_bytes: 30 * GB, sites: 100_000, uploads: 0, uploaded_bytes: 0, raw_bytes: 0 }
	const lines = render({ r2, free_bytes: 15 * GB })
	expect(lines).toContain(
		' R2        30 GB stored · 100,000 sites · above the free 10 GB: ~$0.30/month',
	)
	expect(lines).toContain('           0 B uploaded this run')
	expect(lines).toContain(' Disk      15 GB free (stops below 10 GB)')
})
