import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { SiteMeta } from '../types.ts'
import { open_db, type Db } from './db.ts'
import { create_queue, MAX_ATTEMPTS, type QueueOptions } from './queue.ts'

let dir: string
let db: Db
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'queue-'))
	db = open_db(join(dir, 'state.sqlite'))
})
afterEach(async () => {
	db.close()
	await rm(dir, { recursive: true, force: true })
})

let time = 1_000_000
function queue(overrides: Partial<QueueOptions> = {}) {
	return create_queue(db, {
		lease_ms: 60_000,
		retry_before: Infinity,
		now: () => time,
		...overrides,
	})
}

function meta(origin: string, overrides: Partial<SiteMeta> = {}): SiteMeta {
	return {
		origin,
		rank: 1000,
		status: 'success',
		http_status: 200,
		duration_ms: 100,
		scraped_at: '2026-01-01T00:00:00.000Z',
		css_bytes: 1,
		stylesheet_count: 1,
		line_coverage_ratio: 0.5,
		byte_coverage_ratio: 0.5,
		folder: 'sites/x',
		...overrides,
	}
}

const rows = [
	{ origin: 'https://b.test', rank: 5000 },
	{ origin: 'https://a.test', rank: 1000 },
	{ origin: 'https://c.test', rank: 1000 },
]

test('upserting twice adds nothing and keeps progress', () => {
	const q = queue()
	expect(q.upsert(rows)).toBe(3)
	const site = q.claim()!
	q.record(meta(site.origin))
	expect(q.upsert(rows)).toBe(0)
	expect(q.upsert([...rows, { origin: 'https://d.test', rank: 10 }])).toBe(1)
	expect(q.stats()).toMatchObject({ total: 4, success: 1, pending: 3 })
})

test('claims by rank, then origin, and never hands out a site twice', () => {
	const q = queue()
	q.upsert(rows)
	expect([q.claim()?.origin, q.claim()?.origin, q.claim()?.origin, q.claim()]).toEqual([
		'https://a.test',
		'https://c.test',
		'https://b.test',
		undefined,
	])
})

test('two queues on the same file never claim the same site', () => {
	const other = create_queue(open_db(join(dir, 'state.sqlite')), {
		lease_ms: 60_000,
		retry_before: Infinity,
		now: () => time,
		owner: 'other',
	})
	const q = queue()
	q.upsert(Array.from({ length: 50 }, (_, i) => ({ origin: `https://${i}.test`, rank: i })))
	const claimed: string[] = []
	for (let i = 0; i < 25; i++) {
		claimed.push(q.claim()!.origin, other.claim()!.origin)
	}
	expect(new Set(claimed).size).toBe(50)
	expect(q.claim()).toBeUndefined()
})

test('an expired claim becomes available again, a live one does not', () => {
	const q = queue()
	q.upsert([rows[1]!])
	expect(q.claim()).toBeDefined()
	time += 59_000
	expect(q.claim()).toBeUndefined()
	time += 2_000
	expect(q.claim()?.origin).toBe('https://a.test')
})

test('a crashing site stops being handed out after MAX_ATTEMPTS and ends up failed', () => {
	const q = queue()
	q.upsert([rows[1]!])
	for (let i = 0; i < MAX_ATTEMPTS; i++) {
		expect(q.claim()).toBeDefined()
		time += 61_000
	}
	expect(q.claim()).toBeUndefined()
	expect(q.stats()).toMatchObject({ claimed: 0, failed: 1, failed_final: 1 })
})

test('failed sites are only retried by a later run, up to MAX_ATTEMPTS', () => {
	const first_run = queue({ retry_before: time })
	first_run.upsert([rows[1]!])
	const site = first_run.claim()!
	first_run.record(meta(site.origin, { status: 'failed', error: 'timeout' }))
	expect(first_run.claim()).toBeUndefined()
	expect(first_run.stats()).toMatchObject({ failed: 1, retry_now: 0 })

	time += 1000
	for (let run = 1; run < MAX_ATTEMPTS; run++) {
		const next_run = queue({ retry_before: time })
		// This run retries it: it failed before the run started
		expect(next_run.stats()).toMatchObject({ failed: 1, retry_now: 1 })
		expect(next_run.claim()?.origin).toBe(site.origin)
		next_run.record(meta(site.origin, { status: 'failed', error: 'timeout' }))
		expect(next_run.stats()).toMatchObject({ failed: 1, retry_now: 0 })
		time += 1000
	}
	expect(queue({ retry_before: time }).claim()).toBeUndefined()
	expect(queue().stats()).toMatchObject({ failed: 1, failed_final: 1 })
})

test('release puts a site back, optionally refunding the attempt', () => {
	const q = queue()
	q.upsert([rows[1]!])
	q.claim()
	q.release('https://a.test', { refund: true })
	expect(q.stats()).toMatchObject({ pending: 1, claimed: 0 })
	expect(db.prepare('SELECT attempts FROM sites').get()).toEqual({ attempts: 0 })
	q.claim()
	q.release('https://a.test', { refund: false })
	expect(db.prepare('SELECT attempts FROM sites').get()).toEqual({ attempts: 1 })
})

test('adopt fills in a finished site but never overwrites a final result', () => {
	const q = queue()
	q.upsert([rows[1]!])
	expect(q.adopt(meta('https://a.test'))).toBe(true)
	expect(q.adopt(meta('https://a.test', { http_status: 500 }))).toBe(false)
	expect(db.prepare('SELECT http_status, status FROM sites').get()).toEqual({
		http_status: 200,
		status: 'success',
	})
	expect(q.adopt(meta('https://unknown.test'))).toBe(false)
})

test('lists the sites by rank, then origin, optionally limited', () => {
	const q = queue()
	q.upsert(rows)
	expect(q.list().map((site) => site.origin)).toEqual([
		'https://a.test',
		'https://c.test',
		'https://b.test',
	])
	expect(q.list(2)).toEqual([
		{ origin: 'https://a.test', rank: 1000 },
		{ origin: 'https://c.test', rank: 1000 },
	])
})

test('hands out sites with the same rank in the order of the list file, not alphabetical', () => {
	const q = queue()
	q.upsert([
		{ origin: 'https://z.test', rank: 1000, position: 1 },
		{ origin: 'https://a.test', rank: 1000, position: 2 },
		{ origin: 'https://first.test', rank: 500, position: 3 },
	])
	expect(q.list().map((site) => site.origin)).toEqual([
		'https://first.test',
		'https://z.test',
		'https://a.test',
	])
	expect([q.claim()?.origin, q.claim()?.origin, q.claim()?.origin]).toEqual([
		'https://first.test',
		'https://z.test',
		'https://a.test',
	])
})

test('fills in a missing position later, without counting it as a new site', () => {
	const q = queue()
	q.upsert(rows)
	expect(
		q.upsert([
			{ origin: 'https://c.test', rank: 1000, position: 1 },
			{ origin: 'https://a.test', rank: 1000, position: 2 },
		]),
	).toBe(0)
	expect(
		q
			.list()
			.map((site) => site.origin)
			.slice(0, 2),
	).toEqual(['https://c.test', 'https://a.test'])
	// A position that is there stays
	q.upsert([
		{ origin: 'https://c.test', rank: 1000, position: 99 },
		{ origin: 'https://a.test', rank: 1000, position: 0 },
	])
	expect(
		q
			.list()
			.map((site) => site.origin)
			.slice(0, 2),
	).toEqual(['https://c.test', 'https://a.test'])
})

test('stats report the median duration of successful scrapes', () => {
	const q = queue()
	q.upsert([...rows])
	for (const duration of [300, 100, 200]) {
		const site = q.claim()!
		q.record(meta(site.origin, { duration_ms: duration }))
	}
	expect(q.stats()).toMatchObject({ success: 3, median_duration_ms: 200 })
})

test('adds up the size of the files of all sites', () => {
	const q = queue()
	q.upsert(rows)
	expect(q.stats().disk_bytes).toBe(0)
	q.record(meta(q.claim()!.origin, { disk_bytes: 1000 }))
	q.record(meta(q.claim()!.origin, { disk_bytes: 234 }))
	// A site from before the size was measured
	q.record(meta(q.claim()!.origin))
	expect(q.stats().disk_bytes).toBe(1234)
})

test('says why sites were skipped, and sorts failures into kinds', () => {
	const q = queue()
	const errors = [
		'timed out after 60s',
		'page.goto: net::ERR_NAME_NOT_RESOLVED at https://x.test/',
		'page.goto: net::ERR_CERT_DATE_INVALID at https://x.test/',
		'page.goto: net::ERR_CONNECTION_REFUSED at https://x.test/',
		'could not write results: EACCES',
		'something else',
		'Timeout 30000ms exceeded',
	]
	const skips = ['robots.txt', 'robots.txt', 'too_large']
	q.upsert([...errors, ...skips].map((_, i) => ({ origin: `https://${i}.test`, rank: i + 1 })))
	for (const error of errors) {
		q.record(meta(q.claim()!.origin, { status: 'failed', error }))
	}
	for (const skip_reason of skips) {
		q.record(meta(q.claim()!.origin, { status: 'skipped', skip_reason }))
	}
	expect(q.breakdown()).toEqual({
		skipped: { 'robots.txt': 2, too_large: 1 },
		failed: { timeout: 2, dns: 1, tls: 1, connection: 1, write: 1, other: 1 },
	})
})
