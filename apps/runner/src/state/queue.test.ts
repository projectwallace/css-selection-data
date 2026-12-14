import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { open_db, type Db } from './db.ts'
import { create_queue } from './queue.ts'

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

const rows = [
	{ origin: 'https://b.test', rank: 5000 },
	{ origin: 'https://a.test', rank: 1000 },
	{ origin: 'https://c.test', rank: 1000 },
]

test('upserting twice adds nothing, and new origins are added', () => {
	const queue = create_queue(db)
	expect(queue.upsert(rows)).toBe(3)
	expect(queue.upsert(rows)).toBe(0)
	expect(queue.upsert([...rows, { origin: 'https://d.test', rank: 10 }])).toBe(1)
	expect(queue.stats()).toEqual({ total: 4, pending: 4 })
})

test('upserting keeps the rank and progress of a known origin', () => {
	const queue = create_queue(db)
	queue.upsert(rows)
	db.exec("UPDATE sites SET status = 'success' WHERE origin = 'https://a.test'")
	queue.upsert([{ origin: 'https://a.test', rank: 99_999 }])
	expect(
		db.prepare("SELECT status, rank FROM sites WHERE origin = 'https://a.test'").get(),
	).toEqual({
		status: 'success',
		rank: 1000,
	})
	expect(queue.stats()).toEqual({ total: 3, pending: 2 })
})

test('lists the sites by rank, then origin, optionally limited', () => {
	const queue = create_queue(db)
	queue.upsert(rows)
	expect(queue.list()).toEqual([
		{ origin: 'https://a.test', rank: 1000 },
		{ origin: 'https://c.test', rank: 1000 },
		{ origin: 'https://b.test', rank: 5000 },
	])
	expect(queue.list(2).map((site) => site.origin)).toEqual(['https://a.test', 'https://c.test'])
})

test('keeps sites with the same rank in the order of the list file, not alphabetical', () => {
	const queue = create_queue(db)
	queue.upsert([
		{ origin: 'https://z.test', rank: 1000, position: 1 },
		{ origin: 'https://a.test', rank: 1000, position: 2 },
		{ origin: 'https://m.test', rank: 1000, position: 3 },
		{ origin: 'https://first.test', rank: 500, position: 4 },
	])
	expect(queue.list().map((site) => site.origin)).toEqual([
		'https://first.test',
		'https://z.test',
		'https://a.test',
		'https://m.test',
	])
})

test('fills in a missing position later, without counting it as a new site', () => {
	const queue = create_queue(db)
	queue.upsert(rows)
	expect(queue.list().map((site) => site.origin)).toEqual([
		'https://a.test',
		'https://c.test',
		'https://b.test',
	])

	const with_positions = [
		{ origin: 'https://c.test', rank: 1000, position: 1 },
		{ origin: 'https://a.test', rank: 1000, position: 2 },
		{ origin: 'https://b.test', rank: 5000, position: 3 },
	]
	expect(queue.upsert(with_positions)).toBe(0)
	expect(queue.list().map((site) => site.origin)).toEqual([
		'https://c.test',
		'https://a.test',
		'https://b.test',
	])

	// A position that is there stays
	queue.upsert([
		{ origin: 'https://c.test', rank: 1000, position: 99 },
		{ origin: 'https://a.test', rank: 1000, position: 0 },
	])
	expect(queue.list().map((site) => site.origin)).toEqual([
		'https://c.test',
		'https://a.test',
		'https://b.test',
	])
})

test('an empty queue has no sites', () => {
	expect(create_queue(db).stats()).toEqual({ total: 0, pending: 0 })
})
