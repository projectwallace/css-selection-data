import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Outcome, SiteMeta } from '../types.ts'
import { create_site_store } from './site-store.ts'

let out: string
beforeEach(async () => {
	out = await mkdtemp(join(tmpdir(), 'site-store-'))
})
afterEach(() => rm(out, { recursive: true, force: true }))

function meta(overrides: Partial<SiteMeta> = {}): SiteMeta {
	return {
		origin: 'https://example.com',
		rank: 1000,
		status: 'success',
		http_status: 200,
		duration_ms: 5,
		scraped_at: '2026-01-01T00:00:00.000Z',
		css_bytes: 10,
		stylesheet_count: 2,
		line_coverage_ratio: 0.5,
		byte_coverage_ratio: 0.5,
		folder: 'sites/example.com',
		...overrides,
	}
}

const success: Outcome = {
	meta: meta(),
	files: {
		sources: [
			{ type: 'style', url: 'https://example.com/', css: 'a{color:red}' },
			{
				type: 'link',
				url: 'https://example.com/a.css',
				href: 'https://example.com/a.css',
				rel: 'stylesheet',
				css: 'p{margin:0}',
			},
		],
		result_json: '{"analysis":{},"coverage":{}}',
	},
}

test('writes css, sources, result and meta files', async () => {
	await create_site_store(out).write(success)
	const folder = join(out, 'sites/example.com')
	expect((await readdir(folder)).toSorted()).toEqual([
		'1.css',
		'2.css',
		'meta.json',
		'result.json',
		'sources.json',
	])
	expect(await readFile(join(folder, '1.css'), 'utf8')).toBe('a{color:red}')
	expect(JSON.parse(await readFile(join(folder, 'sources.json'), 'utf8'))).toEqual([
		{ file: '1.css', type: 'style', url: 'https://example.com/' },
		{
			file: '2.css',
			type: 'link',
			url: 'https://example.com/a.css',
			href: 'https://example.com/a.css',
			rel: 'stylesheet',
		},
	])
	const files = ['1.css', '2.css', 'result.json', 'sources.json']
	const sizes = await Promise.all(files.map(async (name) => (await stat(join(folder, name))).size))
	const disk_bytes = sizes.reduce((sum, size) => sum + size, 0)
	expect(JSON.parse(await readFile(join(folder, 'meta.json'), 'utf8'))).toEqual({
		...success.meta,
		disk_bytes,
	})
})

test('returns the metadata with the size of the files, which is zero for a site that is not stored', async () => {
	const store = create_site_store(out)
	expect((await store.write(success)).disk_bytes).toBeGreaterThan(40)
	const failed = await store.write({ meta: meta({ status: 'failed', error: 'timeout' }) })
	expect(failed).toEqual({ ...meta({ status: 'failed', error: 'timeout' }), disk_bytes: 0 })
})

test('skipped and failed sites are not stored: they live in the DB only', async () => {
	const store = create_site_store(out)
	await store.write({ meta: meta({ status: 'skipped', skip_reason: 'robots.txt' }) })
	await store.write({
		meta: meta({
			origin: 'https://b.test',
			folder: 'sites/b.test',
			status: 'failed',
			error: 'timeout',
		}),
	})
	await expect(readdir(join(out, 'sites'))).rejects.toThrow(/ENOENT/)
})

test('a failed retry leaves an earlier successful folder alone', async () => {
	const store = create_site_store(out)
	await store.write(success)
	await store.write({ meta: meta({ status: 'failed', error: 'timeout' }) })
	expect(JSON.parse(await readFile(join(out, 'sites/example.com/meta.json'), 'utf8')).status).toBe(
		'success',
	)
})

test('a second write replaces the folder without leaving anything behind', async () => {
	const store = create_site_store(out)
	await store.write(success)
	await store.write({ ...success, meta: meta({ css_bytes: 99 }) })
	expect(
		JSON.parse(await readFile(join(out, 'sites/example.com/meta.json'), 'utf8')).css_bytes,
	).toBe(99)
	expect(await readdir(join(out, 'sites'))).toEqual(['example.com'])
})

test('a failed write leaves no partial folder and keeps the previous one', async () => {
	const store = create_site_store(out)
	await store.write(success)
	const broken: Outcome = {
		meta: meta(),
		files: {
			sources: [
				{ type: 'style', url: 'https://example.com/', css: undefined as unknown as string },
			],
			result_json: '{}',
		},
	}
	await expect(store.write(broken)).rejects.toThrow(/undefined|string|Buffer/)
	expect(await readdir(join(out, 'sites'))).toEqual(['example.com'])
	expect(JSON.parse(await readFile(join(out, 'sites/example.com/meta.json'), 'utf8')).status).toBe(
		'success',
	)
})

test('lists the meta of finished folders and ignores leftovers', async () => {
	const store = create_site_store(out)
	await store.write(success)
	await mkdir(join(out, 'sites/.tmp-crashed'), { recursive: true })
	await writeFile(
		join(out, 'sites/.tmp-crashed/meta.json'),
		JSON.stringify(meta({ origin: 'https://crashed.test' })),
	)
	await mkdir(join(out, 'sites/no-meta'), { recursive: true })
	const listed: SiteMeta[] = []
	for await (const item of store.list_meta()) {
		listed.push(item)
	}
	expect(listed.map((item) => item.origin)).toEqual(['https://example.com'])
	expect(await store.clean_leftovers(10 * 60_000)).toBe(0) // too recent: could be a write in progress
	expect(await store.clean_leftovers(0)).toBe(1)
	expect((await readdir(join(out, 'sites'))).toSorted()).toEqual(['example.com', 'no-meta'])
})

test('listing an output folder without sites is empty', async () => {
	const store = create_site_store(out)
	const listed: SiteMeta[] = []
	for await (const item of store.list_meta()) {
		listed.push(item)
	}
	expect(listed).toEqual([])
	expect(await store.clean_leftovers()).toBe(0)
})
