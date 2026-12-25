import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { open_db } from '../state/db.ts'
import { pack, unpack } from '../store/archive.ts'
import { start_fake_r2, type FakeR2 } from '../store/fake-r2.ts'
import { create_site_store } from '../store/site-store.ts'
import { StoreUnavailableError } from '../store/store-error.ts'
import type { SiteMeta } from '../types.ts'
import { sync_command, verify_command, type SyncOptions } from './sync.ts'

let out: string
let r2: FakeR2
let lines: string[]
beforeEach(async () => {
	out = await mkdtemp(join(tmpdir(), 'sync-'))
	r2 = await start_fake_r2({ page_size: 3 })
	lines = []
})
afterEach(async () => {
	await r2.close()
	await rm(out, { recursive: true, force: true })
})

function meta(origin: string): SiteMeta {
	return {
		origin,
		rank: 1,
		status: 'success',
		duration_ms: 1,
		scraped_at: '2026-01-01T00:00:00.000Z',
		css_bytes: 4,
		stylesheet_count: 1,
		folder: `sites/${new URL(origin).hostname}`,
	}
}

async function write_sites(count: number) {
	const store = create_site_store(out)
	for (let i = 0; i < count; i++) {
		await store.write({
			meta: meta(`https://site${i}.test`),
			files: {
				sources: [{ type: 'style', url: `https://site${i}.test/`, css: `a{z-index:${i}}` }],
				result_json: '{}',
			},
		})
	}
}

function options(overrides: Partial<SyncOptions> = {}): SyncOptions {
	return {
		out,
		client: r2.client(),
		concurrency: 3,
		signal: new AbortController().signal,
		log: (line) => lines.push(line),
		...overrides,
	}
}

test('uploads every successful folder as one archive, and skips unfinished, skipped and failed ones', async () => {
	await write_sites(5)
	await mkdir(join(out, 'sites/.tmp-leftover'), { recursive: true })
	await mkdir(join(out, 'sites/unfinished.test'), { recursive: true })
	await writeFile(join(out, 'sites/unfinished.test/1.css'), 'a{}')
	// Written by an older version, which stored failed sites too
	await mkdir(join(out, 'sites/failed.test'), { recursive: true })
	await writeFile(
		join(out, 'sites/failed.test/meta.json'),
		JSON.stringify({ ...meta('https://failed.test'), status: 'failed', error: 'timeout' }),
	)

	const result = await sync_command(options())
	expect(result).toMatchObject({ folders: 5, uploaded: 5, up_to_date: 0, failed: 0 })
	expect(result.packed_bytes).toBeGreaterThan(0)
	expect([...r2.objects.keys()].toSorted()).toEqual([
		'sites/site0.test.tar.gz',
		'sites/site1.test.tar.gz',
		'sites/site2.test.tar.gz',
		'sites/site3.test.tar.gz',
		'sites/site4.test.tar.gz',
	])
	const files = await unpack(r2.objects.get('sites/site3.test.tar.gz')!.body)
	expect([...files.keys()]).toEqual(['1.css', 'result.json', 'sources.json', 'meta.json'])
	expect(files.get('1.css')?.toString()).toBe('a{z-index:3}')
})

test('a second run uploads only folders that changed since', async () => {
	await write_sites(3)
	await sync_command(options())
	r2.log.length = 0

	expect(await sync_command(options())).toMatchObject({ uploaded: 0, up_to_date: 3 })
	// site1 was scraped again after the upload
	const later = new Date(Date.now() + 60_000)
	await utimes(join(out, 'sites/site1.test/meta.json'), later, later)
	expect(await sync_command(options())).toMatchObject({ uploaded: 1, up_to_date: 2 })
	expect(r2.log.filter((line) => line.startsWith('PUT'))).toEqual([
		'PUT sites/site1.test.tar.gz 200',
	])
})

test('--limit and --dry-run', async () => {
	await write_sites(5)
	expect(await sync_command(options({ dry_run: true }))).toMatchObject({ uploaded: 5 })
	expect(r2.objects.size).toBe(0)
	expect(await sync_command(options({ limit: 2 }))).toMatchObject({ uploaded: 2 })
	expect(r2.objects.size).toBe(2)
})

test('stops when R2 cannot be reached, and a new run continues', async () => {
	await write_sites(4)
	r2.fail_next(100, 503)
	await expect(sync_command(options({ client: r2.client({ attempts: 2 }) }))).rejects.toThrow(
		'R2 LIST sites/ failed: 503 InternalError',
	)
	r2.fail_next(0, 503)

	// R2 goes down after two uploads
	const client = r2.client()
	const put = vi
		.fn<typeof client.put>()
		.mockImplementationOnce(client.put)
		.mockImplementationOnce(client.put)
		.mockRejectedValue(new StoreUnavailableError('R2 PUT failed: 503'))
	const flaky = { ...client, put }
	const result = await sync_command(options({ client: flaky, concurrency: 1 }))
	expect(result).toMatchObject({ uploaded: 2, failed: 0, stopped: 'R2 PUT failed: 503' })
	expect(await sync_command(options())).toMatchObject({ uploaded: 2, up_to_date: 2 })
})

test('saves a copy of the database when there is one', async () => {
	await write_sites(1)
	open_db(join(out, 'state.sqlite')).close()
	await sync_command(options())
	expect([...r2.objects.keys()].some((key) => /^state\/state-.+\.sqlite\.gz$/.test(key))).toBe(true)
})

test('verify compares random sites byte for byte', async () => {
	await write_sites(4)
	await sync_command(options())
	expect(await verify_command({ out, client: r2.client(), count: 10, log: () => {} })).toEqual({
		checked: 4,
		mismatched: [],
	})
	await r2.client().put('sites/site2.test.tar.gz', await pack([{ name: 'meta.json', data: '{}' }]))
	const result = await verify_command({
		out,
		client: r2.client(),
		count: 4,
		log: (line) => lines.push(line),
	})
	expect(result.mismatched).toEqual(['site2.test'])
	expect(lines).toContain('site2.test: 4 files on disk, 1 in R2')
})
