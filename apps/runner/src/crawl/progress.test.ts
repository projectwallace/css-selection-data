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
	median_duration_ms: 4200,
	disk_bytes: 0,
}

test('shows counts, median duration and ETA', () => {
	expect(format_progress(stats, 4)).toBe(
		'done 380/1000 · (350 scraped, 30 skipped) · failed 6 · retry-later 10 · pending 600 · median 4.2s · ETA 11m',
	)
})

test('has no ETA before the first success', () => {
	expect(
		format_progress({ ...stats, median_duration_ms: undefined, failed: 0, failed_final: 0 }, 4),
	).toContain('median ? · ETA ?')
})
