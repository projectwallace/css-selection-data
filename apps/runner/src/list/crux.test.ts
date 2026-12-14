import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { open_db, type Db } from '../state/db.ts'
import { create_queue } from '../state/queue.ts'
import { load_list, parse_crux } from './crux.ts'

const csv = [
	'origin,rank',
	'https://example.com,1000',
	'https://www.example.com,1000',
	'http://insecure.test,5000',
	'https://rare.test,100000',
	'https://far.test,1000000',
	'',
].join('\n')

let dir: string
let db: Db
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'crux-'))
	db = open_db(join(dir, 'state.sqlite'))
})
afterEach(async () => {
	db.close()
	await rm(dir, { recursive: true, force: true })
})

function queue() {
	return create_queue(db, { lease_ms: 60_000, retry_before: Infinity })
}

test('keeps origins within the max rank', async () => {
	const { sites, lines } = await parse_crux(Readable.from(csv), 5000)
	expect(sites).toEqual([
		{ origin: 'https://example.com', rank: 1000, position: 1 },
		{ origin: 'https://www.example.com', rank: 1000, position: 2 },
		{ origin: 'http://insecure.test', rank: 5000, position: 3 },
	])
	expect(lines).toBe(5)
})

test('numbers the origins by their place in the file, also past the ones out of range', async () => {
	const { sites } = await parse_crux(Readable.from(csv), 5000)
	expect(sites.map((site) => site.position)).toEqual([1, 2, 3])
	const { sites: later } = await parse_crux(
		Readable.from('origin,rank\nhttps://far.test,1000000\nhttps://near.test,1000\n'),
		5000,
	)
	expect(later).toEqual([{ origin: 'https://near.test', rank: 1000, position: 2 }])
})

test('rejects a file with another header', async () => {
	await expect(parse_crux(Readable.from('url,popularity\nhttps://a.test,1'), 10)).rejects.toThrow(
		/Unexpected header/,
	)
})

test('rejects an empty file, and a file without origins in range', async () => {
	await expect(parse_crux(Readable.from(''), 10)).rejects.toThrow(/empty/)
	await expect(parse_crux(Readable.from('origin,rank\nhttps://a.test,1000'), 10)).rejects.toThrow(
		/No origins/,
	)
})

test('rejects a list that is mostly malformed, but skips a few bad lines', async () => {
	const few = `origin,rank\nnot a url,1000\nhttps://ok.test,1000\n`
	expect((await parse_crux(Readable.from(few), 5000)).malformed).toBe(1)
	const many = ['origin,rank', ...Array.from({ length: 500 }, () => 'garbage')].join('\n')
	await expect(parse_crux(Readable.from(many), 5000)).rejects.toThrow(/broken/)
})

test('loads a local file, also gzipped, and twice is a no-op', async () => {
	const plain = join(dir, 'list.csv')
	const zipped = join(dir, 'list.csv.gz')
	await writeFile(plain, csv)
	await writeFile(zipped, gzipSync(csv))
	const q = queue()
	expect(await load_list({ out: dir, source: plain, max_rank: 5000, queue: q })).toMatchObject({
		added: 3,
		accepted: 3,
	})
	expect(await load_list({ out: dir, source: zipped, max_rank: 5000, queue: q })).toMatchObject({
		added: 0,
		accepted: 3,
	})
	expect(q.stats().total).toBe(3)
	// Raising the cut-off later adds the new sites only
	expect(await load_list({ out: dir, source: plain, max_rank: 100_000, queue: q })).toMatchObject({
		added: 1,
	})
})

test('lists sites with the same rank in the order of the file', async () => {
	const file = join(dir, 'order.csv')
	await writeFile(
		file,
		'origin,rank\nhttps://zebra.test,1000\nhttps://apple.test,1000\nhttps://mango.test,1000\n',
	)
	const q = queue()
	await load_list({ out: dir, source: file, max_rank: 5000, queue: q })
	expect(q.list().map((site) => site.origin)).toEqual([
		'https://zebra.test',
		'https://apple.test',
		'https://mango.test',
	])
})

test('downloads once per month and caches the file', async () => {
	const fetch_fn = vi.fn<typeof fetch>(async () => new Response(gzipSync(csv)))
	const options = {
		out: dir,
		source: 'https://lists.test/current.csv.gz',
		max_rank: 5000,
		queue: queue(),
		fetch_fn: fetch_fn as unknown as typeof fetch,
		now: () => new Date('2026-12-14T00:00:00Z'),
	}
	expect(await load_list(options)).toMatchObject({
		added: 3,
		file: join(dir, 'cache/crux-2026-12.csv.gz'),
	})
	expect(await load_list(options)).toMatchObject({ added: 0 })
	expect(fetch_fn).toHaveBeenCalledTimes(1)
	expect(await readdir(join(dir, 'cache'))).toEqual(['crux-2026-12.csv.gz'])
	// A new month downloads again
	await load_list({ ...options, now: () => new Date('2027-01-02T00:00:00Z') })
	expect(fetch_fn).toHaveBeenCalledTimes(2)
})

test('a failed or broken download leaves the list and the cache untouched', async () => {
	const q = queue()
	q.upsert([{ origin: 'https://existing.test', rank: 1 }])
	const base = { out: dir, source: 'https://lists.test/current.csv', max_rank: 5000, queue: q }
	const failing = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch
	await expect(load_list({ ...base, fetch_fn: failing })).rejects.toThrow(/HTTP 503/)
	const broken = (async () => new Response('<html>not a list</html>')) as unknown as typeof fetch
	await expect(load_list({ ...base, fetch_fn: broken })).rejects.toThrow(/Unexpected header/)
	expect(q.stats().total).toBe(1)
	expect(await readdir(join(dir, 'cache'))).toEqual([])
})
