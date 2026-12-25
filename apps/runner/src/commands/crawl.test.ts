import { Hono } from 'hono'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { start_server, type TestServer } from '../test-server.ts'
import { unpack } from '../store/archive.ts'
import { start_fake_r2 } from '../store/fake-r2.ts'
import { open_db } from '../state/db.ts'
import { crawl_command, type CrawlOptions } from './crawl.ts'
import { list_command } from './list.ts'
import { sleep } from '../sleep.ts'
import { recording_reporter } from '../ui/test-reporter.ts'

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
		reporter: recording_reporter(),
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

		// Only the successful sites (good, good2 and broken) are stored: the rest live in the DB only
		const folders = (await readdir(join(out, 'sites'))).toSorted()
		expect(folders).toHaveLength(3)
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
		// Not this one: it leaves the failed sites alone
		expect((await crawl_command(options({ retry: false }))).processed).toBe(0)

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

test(
	'with R2, writes one archive per site and nothing to <out>/sites',
	{ timeout: 60_000 },
	async () => {
		const r2_out = await mkdtemp(join(tmpdir(), 'crawl-r2-'))
		const r2 = await start_fake_r2()
		try {
			const list = [`${origins.good},1000`, `${origins.robots},2000`, `${origins.dead},3000`]
			await writeFile(join(r2_out, 'list.csv'), ['origin,rank', ...list].join('\n'))
			await list_command({
				out: r2_out,
				source: join(r2_out, 'list.csv'),
				max_rank: 1_000_000,
				log: () => {},
			})

			const reporter = recording_reporter(10)
			const result = await crawl_command(options({ out: r2_out, r2: r2.client(), reporter }))
			expect(result).toEqual({ processed: 3, reason: 'drained' })
			// The dashboard shows the bucket, counted from the listing and the uploads
			expect(reporter.views.every((view) => view.r2 !== undefined)).toBe(true)
			expect(Math.max(...reporter.views.map((view) => Number(view.r2?.uploads)))).toBeGreaterThan(0)
			expect(await readdir(r2_out)).not.toContain('sites')

			const keys = [...r2.objects.keys()]
			// Only the good site: the skipped and the failed one live in the DB only
			expect(keys.filter((key) => key.startsWith('sites/'))).toHaveLength(1)
			expect(keys.filter((key) => key.startsWith('state/'))).toHaveLength(1)
			const good = keys.find((key) =>
				key.startsWith(`sites/${new URL(origins.good!).hostname}_${new URL(origins.good!).port}`),
			)!
			const files = await unpack(r2.objects.get(good)!.body)
			expect([...files.keys()]).toEqual(['1.css', 'sources.json', 'result.json', 'meta.json'])
			expect(JSON.parse(files.get('meta.json')!.toString())).toMatchObject({
				status: 'success',
				origin: origins.good,
			})

			// A normal start downloads no archives: every site already has its row
			r2.log.length = 0
			await crawl_command(options({ out: r2_out, r2: r2.client() }))
			expect(r2.log.filter((line) => line.startsWith('GET sites/'))).toEqual([])
		} finally {
			await r2.close()
			await rm(r2_out, { recursive: true, force: true })
		}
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

test('tells the reporter how the crawl goes, and how it ended', { timeout: 60_000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'crawl-report-'))
	const server = await start_server(
		new Hono().get('/', async (c) => {
			await sleep(300)
			return c.html(page)
		}),
	)
	try {
		await writeFile(join(dir, 'list.csv'), ['origin,rank', `${server.origin},1000`].join('\n'))
		await list_command({
			out: dir,
			source: join(dir, 'list.csv'),
			max_rank: 1_000_000,
			log: () => {},
		})
		const reporter = recording_reporter(50)
		await crawl_command(options({ out: dir, reporter, min_free_gb: 1 }))

		expect(reporter.started).toEqual([{ out: dir, concurrency: 3 }])
		// While the site was being scraped it was on the list of active sites
		expect(
			reporter.views.some((view) => view.active.some((site) => site.origin === server.origin)),
		).toBe(true)
		const first = reporter.views[0]!
		expect(first).toMatchObject({ out: dir, concurrency: 3, stopping: false, stats: { total: 1 } })
		expect(first.free_bytes).toBeGreaterThan(0)
		expect(first.min_free_bytes).toBe(1024 ** 3)

		expect(reporter.summaries).toHaveLength(1)
		expect(reporter.summaries[0]).toMatchObject({
			reason: 'drained',
			processed: 1,
			stats: { success: 1, pending: 0 },
		})
		expect(reporter.summaries[0]!.stats.disk_bytes).toBeGreaterThan(0)
		expect(reporter.closed).toBe(1)
	} finally {
		await server.close()
		await rm(dir, { recursive: true, force: true })
	}
})

test('a reporter that breaks does not stop the crawl', { timeout: 60_000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'crawl-report-'))
	const server = await start_server(new Hono().get('/', (c) => c.html(page)))
	try {
		await writeFile(join(dir, 'list.csv'), ['origin,rank', `${server.origin},1000`].join('\n'))
		await list_command({
			out: dir,
			source: join(dir, 'list.csv'),
			max_rank: 1_000_000,
			log: () => {},
		})
		const reporter = recording_reporter()
		reporter.update = () => {
			throw new Error('terminal went away')
		}
		const result = await crawl_command(options({ out: dir, reporter }))
		expect(result).toEqual({ processed: 1, reason: 'drained' })
		expect(reporter.logs).toContain('could not show progress: terminal went away')
	} finally {
		await server.close()
		await rm(dir, { recursive: true, force: true })
	}
})
