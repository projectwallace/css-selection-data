import { Hono } from 'hono'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { start_server } from '../test-server.ts'
import { create_browser_pool, type BrowserPool } from './browser-pool.ts'
import { InfraError } from './infra-error.ts'
import { run_site, type Limits, type PageSource, type ScrapeFn } from './site-run.ts'

let pool: BrowserPool
beforeAll(() => {
	pool = create_browser_pool()
})
afterAll(() => pool.close())

// Crashes the browser that runs the page, then hangs like a page whose browser is gone
function crash_browser(get_browser: () => Browser | undefined): ScrapeFn {
	return async (page: Page) => {
		await page.goto('about:blank')
		void get_browser()?.close()
		return never_finishes()
	}
}

// Resolves never: stands in for a page that hangs
function never_finishes(): Promise<never> {
	return new Promise(() => {})
}

const limits: Limits = { site_timeout_ms: 10_000, max_site_bytes: 256 * 1024 * 1024 }

function site_app(html = '<style>a{color:red}</style><a>x</a>') {
	return new Hono().get('/', (c) => c.html(html))
}

test('scrapes a site into a success outcome with files', { timeout: 20_000 }, async () => {
	const server = await start_server(site_app())
	try {
		const site = { origin: server.origin, rank: 1000 }
		const { meta, files } = await run_site(site, pool, limits)
		expect(meta).toMatchObject({
			origin: server.origin,
			rank: 1000,
			status: 'success',
			http_status: 200,
			stylesheet_count: 1,
			css_bytes: 'a{color:red}'.length,
		})
		expect(files?.sources).toHaveLength(1)
		expect(JSON.parse(files!.result_json)).toHaveProperty('analysis')
	} finally {
		await server.close()
	}
})

test('keeps the http status of an error page', { timeout: 20_000 }, async () => {
	const server = await start_server(
		new Hono().get('/', (c) => c.html('<style>a{color:red}</style>', 503)),
	)
	try {
		const { meta } = await run_site({ origin: server.origin, rank: 1 }, pool, limits)
		expect(meta).toMatchObject({ status: 'success', http_status: 503 })
	} finally {
		await server.close()
	}
})

test('a robots-meta page is skipped with its status', { timeout: 20_000 }, async () => {
	const server = await start_server(site_app('<meta name="robots" content="noindex"><a>x</a>'))
	try {
		const { meta, files } = await run_site({ origin: server.origin, rank: 1 }, pool, limits)
		expect(meta).toMatchObject({ status: 'skipped', skip_reason: 'robots-meta', http_status: 200 })
		expect(files).toBeUndefined()
	} finally {
		await server.close()
	}
})

test('an unreachable site is a failure, not a crash', { timeout: 40_000 }, async () => {
	// A port that was just in use and is now closed
	const server = await start_server(site_app())
	await server.close()
	const { meta } = await run_site({ origin: server.origin, rank: 1 }, pool, limits)
	expect(meta.status).toBe('failed')
	expect(meta.error).toMatch(/ERR_CONNECTION_REFUSED|refused/)
})

test('a result over the size cap is skipped as too_large', { timeout: 20_000 }, async () => {
	const server = await start_server(site_app())
	try {
		const { meta, files } = await run_site({ origin: server.origin, rank: 1 }, pool, {
			...limits,
			max_site_bytes: 100,
		})
		expect(meta).toMatchObject({ status: 'skipped', skip_reason: 'too_large' })
		expect(files).toBeUndefined()
	} finally {
		await server.close()
	}
})

test(
	'a scrape that hangs is cut off by the watchdog and its page is closed',
	{ timeout: 20_000 },
	async () => {
		let closed = false
		const pages: PageSource = {
			open: async () => ({
				page: undefined as never,
				close: async () => {
					closed = true
				},
			}),
		}
		let signal: AbortSignal | undefined
		function hang(_page: Page, _url: string, options: { signal: AbortSignal }) {
			signal = options.signal
			return never_finishes()
		}
		const started = Date.now()
		const { meta } = await run_site(
			{ origin: 'https://slow.test', rank: 1 },
			pages,
			{ ...limits, site_timeout_ms: 50 },
			{ scrape_fn: hang },
		)
		expect(meta).toMatchObject({ status: 'failed', error: 'timed out after 0s' })
		expect(Date.now() - started).toBeLessThan(2_000)
		expect(closed).toBe(true)
		expect(signal?.aborted).toBe(true)
	},
)

test('an exception while scraping, or while closing, becomes a failure', async () => {
	const pages: PageSource = {
		open: async () => ({
			page: undefined as never,
			close: async () => {
				throw new Error('close failed')
			},
		}),
	}
	async function explode(): Promise<never> {
		throw new Error('analysis exploded')
	}
	const { meta } = await run_site({ origin: 'https://x.test', rank: 1 }, pages, limits, {
		scrape_fn: explode,
	})
	expect(meta).toMatchObject({ status: 'failed', error: 'analysis exploded' })
})

test('not being able to open a page is an infrastructure error', async () => {
	const pages: PageSource = {
		open: async () => {
			throw new Error('browser not installed')
		},
	}
	await expect(
		run_site({ origin: 'https://x.test', rank: 1 }, pages, limits),
	).rejects.toBeInstanceOf(InfraError)
})

test(
	'a browser that crashes mid-scrape fails that site and the pool recovers',
	{ timeout: 40_000 },
	async () => {
		let browser: Browser | undefined
		const crashy = create_browser_pool({
			launch: async () => (browser = await chromium.launch()),
		})
		const server = await start_server(site_app())
		try {
			const first = await run_site({ origin: server.origin, rank: 1 }, crashy, limits, {
				scrape_fn: crash_browser(() => browser),
			})
			expect(first.meta.status).toBe('failed')

			const second = await run_site({ origin: server.origin, rank: 2 }, crashy, limits)
			expect(second.meta.status).toBe('success')
		} finally {
			await server.close()
			await crashy.close()
		}
	},
)
