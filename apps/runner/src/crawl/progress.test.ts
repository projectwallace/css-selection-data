import { expect, test } from 'vitest'
import type { QueueStats } from '../types.ts'
import { format_progress } from './progress.ts'

const stats: QueueStats = {
	total: 1000,
	pending: 600,
	claimed: 4,
	success: 350,
	skipped: 30,
	failed: 16,
	failed_final: 6,
	retry_now: 0,
	median_duration_ms: 4200,
	disk_bytes: 0,
}

test('shows counts, median duration and ETA', () => {
	expect(format_progress(stats, 4)).toBe(
		'done 380/1000 · (350 scraped, 30 skipped) · failed 6 · retry-later 10 · pending 600 · median 4.2s · ETA 11m',
	)
})

test('counts the failed sites this run retries as work left', () => {
	const line = format_progress(
		{ ...stats, pending: 0, claimed: 0, failed: 410, failed_final: 6, retry_now: 400 },
		4,
	)
	// 400 sites × 4.2s / 4 workers
	expect(line).toContain('retrying 400 · retry-later 4 · pending 0')
	expect(line).toContain('ETA 7m')
})

test('has no ETA before the first success', () => {
	expect(
		format_progress({ ...stats, median_duration_ms: undefined, failed: 0, failed_final: 0 }, 4),
	).toContain('median ? · ETA ?')
})
