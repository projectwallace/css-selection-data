import { Hono } from 'hono'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { start_server, type TestServer } from '../test-server.ts'
import { open_db } from '../state/db.ts'
import { crawl_command, type CrawlOptions } from './crawl.ts'
import { list_command } from './list.ts'

const page = '<style>a{color:red}p{margin:0}</style><a>x</a>'
let servers: TestServer[]
let origins: Record<string, string>
let out: string

beforeAll(async () => {
	out = await mkdtemp(join(tmpdir(), 'crawl-'))
	const good = await start_server(new Hono().get('/', (c) => c.html(page)))
	const good2 = await start_server(new Hono().get('/', (c) => c.html(page)))
	const robots = await start_server(
		new Hono()
			.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /'))
			.get('/', (c) => c.html(page)),
	)
	const meta = await start_server(
		new Hono().get('/', (c) => c.html(`<meta name="robots" content="noindex">${page}`)),
	)
	const broken = await start_server(new Hono().get('/', (c) => c.html(page, 500)))
	const hanging = await start_server(new Hono().get('/', () => new Promise<Response>(() => {})))
	const dead = await start_server(new Hono())
	await dead.close()
	servers = [good, good2, robots, meta, broken, hanging]
	origins = {
		good: good.origin,
		good2: good2.origin,
		robots: robots.origin,
		meta: meta.origin,
		broken: broken.origin,
		hanging: hanging.origin,
		dead: dead.origin,
	}
	const rows = Object.values(origins).map((origin, i) => `${origin},${(i + 1) * 1000}`)
	await writeFile(join(out, 'list.csv'), ['origin,rank', ...rows].join('\n'))
	await list_command({ out, source: join(out, 'list.csv'), max_rank: 1_000_000, log: () => {} })
})
afterAll(async () => {
	await Promise.all(servers.map((server) => server.close()))
	await rm(out, { recursive: true, force: true })
})

function options(overrides: Partial<CrawlOptions> = {}): CrawlOptions {
	return {
		out,
		concurrency: 3,
		min_free_gb: 0,
		site_timeout_s: 2,
		max_site_mb: 256,
		signal: new AbortController().signal,
		log: () => {},
		...overrides,
	}
}

function rows() {
	const db = open_db(join(out, 'state.sqlite'))
	try {
		return db
			.prepare(
				'SELECT origin, status, attempts, http_status, skip_reason, error FROM sites ORDER BY rank',
			)
			.all()
	} finally {
		db.close()
	}
}

test(
	'one run: broken, hanging, dead and disallowed sites never block the others',
	{ timeout: 60_000 },
	async () => {
		const result = await crawl_command(options({ limit: 3 }))
		expect(result).toEqual({ processed: 3, reason: 'limit' })

		// ... and the next run picks up exactly where it left off
		const second = await crawl_command(options())
		expect(second.reason).toBe('drained')
		expect(second.processed).toBe(4)

		const by_origin = Object.fromEntries(rows().map((row) => [row.origin, row]))
		expect(by_origin[origins.good!]).toMatchObject({
			status: 'success',
			http_status: 200,
			attempts: 1,
		})
		expect(by_origin[origins.good2!]).toMatchObject({ status: 'success', attempts: 1 })
		expect(by_origin[origins.broken!]).toMatchObject({ status: 'success', http_status: 500 })
		expect(by_origin[origins.robots!]).toMatchObject({
			status: 'skipped',
			skip_reason: 'robots.txt',
		})
		expect(by_origin[origins.meta!]).toMatchObject({
			status: 'skipped',
			skip_reason: 'robots-meta',
		})
		expect(by_origin[origins.hanging!]).toMatchObject({
			status: 'failed',
			error: 'timed out after 2s',
		})
		expect(by_origin[origins.dead!]).toMatchObject({ status: 'failed' })

		const folders = (await readdir(join(out, 'sites'))).toSorted()
		expect(folders).toHaveLength(7)
		const good_folder = join(
			out,
			'sites',
			folders.find((name) => origins.good!.includes(name.replace('.http', '').replace('_', ':')))!,
		)
		expect((await readdir(good_folder)).toSorted()).toEqual([
			'1.css',
			'meta.json',
			'result.json',
			'sources.json',
		])
		expect(JSON.parse(await readFile(join(good_folder, 'meta.json'), 'utf8'))).toMatchObject({
			status: 'success',
			origin: origins.good,
		})
	},
)

test(
	'a later run retries only the failed sites, until they run out of attempts',
	{ timeout: 60_000 },
	async () => {
		await crawl_command(options())
		await crawl_command(options())
		const failed = rows().filter((row) => row.status === 'failed')
		expect(failed.map((row) => row.attempts)).toEqual([3, 3])
		expect(
			rows()
				.filter((row) => row.status === 'success')
				.every((row) => row.attempts === 1),
		).toBe(true)

		// Nothing left: a further run does nothing
		expect((await crawl_command(options())).processed).toBe(0)
	},
)

test('refuses to run without a list', async () => {
	const empty = await mkdtemp(join(tmpdir(), 'crawl-empty-'))
	try {
		await expect(crawl_command(options({ out: empty }))).rejects.toThrow(/list/)
	} finally {
		await rm(empty, { recursive: true, force: true })
	}
})
