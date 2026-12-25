import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Outcome, SiteMeta } from '../types.ts'
import { unpack } from './archive.ts'
import { start_fake_r2, type FakeR2 } from './fake-r2.ts'
import { create_r2_site_store } from './r2-site-store.ts'
import { create_site_store } from './site-store.ts'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let r2: FakeR2
beforeEach(async () => {
	r2 = await start_fake_r2({ page_size: 2 })
})
afterEach(() => r2.close())

function meta(origin: string, overrides: Partial<SiteMeta> = {}): SiteMeta {
	return {
		origin,
		rank: 1000,
		status: 'success',
		http_status: 200,
		duration_ms: 5,
		scraped_at: '2026-01-01T00:00:00.000Z',
		css_bytes: 10,
		stylesheet_count: 1,
		folder: `sites/${new URL(origin).hostname}`,
		...overrides,
	}
}

const success: Outcome = {
	meta: meta('https://example.com'),
	files: {
		sources: [{ type: 'style', url: 'https://example.com/', css: 'a{color:red}' }],
		result_json: '{"analysis":{},"coverage":{}}',
	},
}

test('writes one archive per site, with the same files a folder on disk gets', async () => {
	const written = await create_r2_site_store(r2.client()).write(success)
	expect([...r2.objects.keys()]).toEqual(['sites/example.com.tar.gz'])
	const archive = await unpack(r2.objects.get('sites/example.com.tar.gz')!.body)

	const dir = await mkdtemp(join(tmpdir(), 'r2-site-store-'))
	try {
		expect(await create_site_store(dir).write(success)).toEqual(written)
		const folder = join(dir, 'sites/example.com')
		const names = await readdir(folder)
		expect([...archive.keys()].toSorted()).toEqual(names.toSorted())
		for (const name of names) {
			expect(archive.get(name)?.toString()).toBe(await readFile(join(folder, name), 'utf8'))
		}
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('skipped and failed sites are not uploaded: they live in the DB only', async () => {
	const store = create_r2_site_store(r2.client())
	const skipped = await store.write({
		meta: meta('https://a.test', { status: 'skipped', skip_reason: 'robots.txt' }),
	})
	await store.write({ meta: meta('https://b.test', { status: 'failed', error: 'timeout' }) })
	expect(skipped.disk_bytes).toBe(0)
	expect(r2.objects.size).toBe(0)
	expect(store.usage()).toMatchObject({ sites: 0, uploads: 0 })
})

test('lists the meta of every site, but downloads only the ones not skipped', async () => {
	const store = create_r2_site_store(r2.client())
	await store.write(success)
	await store.write({ ...success, meta: meta('https://a.test') })
	await store.write({ ...success, meta: meta('https://b.test') })
	r2.objects.set('sites/junk.txt', { body: Buffer.from('x'), last_modified: 0 })
	r2.log.length = 0

	const listed: string[] = []
	for await (const site of store.list_meta((folder) => folder === 'sites/example.com')) {
		listed.push(`${site.origin} ${site.status}`)
	}
	expect(listed).toEqual(['https://a.test success', 'https://b.test success'])
	expect(r2.log.filter((line) => line.startsWith('GET sites/'))).toEqual([
		'GET sites/a.test.tar.gz 200',
		'GET sites/b.test.tar.gz 200',
	])
	expect(await store.clean_leftovers()).toBe(0)
})

test('counts what is in the bucket: the listing plus its own uploads, a re-upload replacing the old size', async () => {
	const client = r2.client()
	await client.put('sites/old.test.tar.gz', Buffer.alloc(1000))
	const store = create_r2_site_store(client)
	expect(store.usage()).toEqual({
		stored_bytes: 0,
		sites: 0,
		uploads: 0,
		uploaded_bytes: 0,
		raw_bytes: 0,
	})

	for await (const _ of store.list_meta(() => true)) {
		// Only lists: every site is skipped
	}
	expect(store.usage()).toMatchObject({ stored_bytes: 1000, sites: 1, uploads: 0 })

	await store.write(success)
	await store.write(success)
	const size = r2.objects.get('sites/example.com.tar.gz')!.body.length
	const usage = store.usage()
	expect(usage).toMatchObject({
		stored_bytes: 1000 + size,
		sites: 2,
		uploads: 2,
		uploaded_bytes: 2 * size,
	})
	expect(usage.raw_bytes).toBeGreaterThan(usage.uploaded_bytes / 2)
})
