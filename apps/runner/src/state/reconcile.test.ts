import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { create_site_store } from '../store/site-store.ts'
import type { SiteMeta } from '../types.ts'
import { open_db, type Db } from './db.ts'
import { create_queue } from './queue.ts'
import { reconcile } from './reconcile.ts'

let dir: string
let db: Db
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'reconcile-'))
	db = open_db(join(dir, 'state.sqlite'))
})
afterEach(async () => {
	db.close()
	await rm(dir, { recursive: true, force: true })
})

function meta(origin: string, status: SiteMeta['status']): SiteMeta {
	return {
		origin,
		rank: 1000,
		status,
		http_status: 200,
		duration_ms: 1,
		scraped_at: '2026-01-01T00:00:00.000Z',
		css_bytes: 1,
		stylesheet_count: 1,
		folder: 'sites/x',
	}
}

test('marks sites with a finished folder as done, even when the DB missed it', async () => {
	const queue = create_queue(db, { lease_ms: 60_000, retry_before: Infinity })
	const store = create_site_store(dir)
	queue.upsert([
		{ origin: 'https://done.test', rank: 1 },
		{ origin: 'https://failed.test', rank: 2 },
		{ origin: 'https://todo.test', rank: 3 },
	])
	queue.claim() // claimed by a process that died after writing the folder
	await store.write({ meta: meta('https://done.test', 'success') })
	// Not stored at all: a failed site only gets a row
	await store.write({ meta: meta('https://failed.test', 'failed') })
	await mkdir(join(dir, 'sites/.tmp-leftover'), { recursive: true })
	await writeFile(join(dir, 'sites/.tmp-leftover/x'), '')

	expect(await reconcile(queue, store, 0)).toEqual({ adopted: 1, cleaned: 1 })
	expect(queue.stats()).toMatchObject({ success: 1, claimed: 0, pending: 2 })
	// Idempotent
	expect(await reconcile(queue, store, 0)).toEqual({ adopted: 0, cleaned: 0 })
})

test('only reads the sites whose row has no result yet', async () => {
	const queue = create_queue(db, { lease_ms: 60_000, retry_before: Infinity })
	const store = create_site_store(dir)
	queue.upsert([
		{ origin: 'https://recorded.test', rank: 1 },
		{ origin: 'https://lost.test', rank: 2 },
	])
	queue.claim()
	queue.record({ ...meta('https://recorded.test', 'success'), folder: 'sites/recorded.test' })
	queue.claim() // lost.test: written, then the process died
	await store.write({
		meta: { ...meta('https://recorded.test', 'success'), folder: 'sites/recorded.test' },
	})
	await store.write({
		meta: { ...meta('https://lost.test', 'success'), folder: 'sites/lost.test' },
	})

	const read: string[] = []
	const spy: typeof store = {
		...store,
		async *list_meta(skip) {
			for await (const site of store.list_meta(skip)) {
				read.push(site.origin)
				yield site
			}
		},
	}
	expect(await reconcile(queue, spy, 0)).toEqual({ adopted: 1, cleaned: 0 })
	expect(read).toEqual(['https://lost.test'])
})
