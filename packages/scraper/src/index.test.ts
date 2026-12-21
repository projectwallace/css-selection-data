import { Hono } from 'hono'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { BOT_NAME, create_user_agent, scrape, type ScrapeResult } from './index.ts'
import { start_server } from './test-server.ts'

let browser: Browser
let page: Page
let user_agent: string

beforeAll(async () => {
	browser = await chromium.launch()
	user_agent = await create_user_agent(browser)
	page = await (await browser.newContext({ userAgent: user_agent })).newPage()
})
afterAll(() => browser.close())

const page_html =
	'<link rel="stylesheet" href="/app.css"><style>\np { margin: 0 }\n.never { margin: 1px }\n</style><a>x</a><p>y</p>'
const css = 'a { COLOR: RED }\n.unused {\n\tcolor: blue;\n}\n'

function site(html: string) {
	return new Hono()
		.get('/', (c) => c.html(html))
		.get('/app.css', (c) => c.body(css, 200, { 'content-type': 'text/css' }))
}

test('scrapes analysis and coverage of a page', { timeout: 15_000 }, async () => {
	const server = await start_server(site(page_html))
	try {
		const result = (await scrape(page, `${server.origin}/`)) as ScrapeResult

		expect(result.url).toBe(`${server.origin}/`)
		expect(result.coverage.total_stylesheets).toBe(2)
		expect(result.coverage.stylesheets.map((sheet) => sheet.url).toSorted()).toEqual([
			`${server.origin}/`,
			`${server.origin}/app.css`,
		])
		expect(result.coverage.covered_lines).toBeGreaterThan(0)
		expect(result.coverage.covered_lines).toBeLessThan(result.coverage.total_lines)
		expect(result.analysis.colors).toMatchObject({ total: 2, unique: { red: 1, blue: 1 } })
		// Every request identifies us
		expect(server.requests.length).toBeGreaterThan(2)
		expect(server.requests.every((request) => request.user_agent === user_agent)).toBe(true)
	} finally {
		await server.close()
	}
})

test('returns the http status and the raw css sources', { timeout: 15_000 }, async () => {
	const server = await start_server(site(page_html).get('/missing', (c) => c.html(page_html, 404)))
	try {
		const ok = (await scrape(page, `${server.origin}/`)) as ScrapeResult
		expect(ok.http_status).toBe(200)
		expect(ok.sources.map((source) => source.type).toSorted()).toEqual(['link', 'style'])
		expect(ok.sources.find((source) => source.type === 'link')?.css).toBe(css)

		const missing = (await scrape(page, `${server.origin}/missing`)) as ScrapeResult
		expect(missing.http_status).toBe(404)
	} finally {
		await server.close()
	}
})

test('scrapes a page that never goes network-idle', { timeout: 20_000 }, async () => {
	const polling = "<script>setInterval(() => fetch('/poll'), 100)</script>"
	const server = await start_server(site(`${page_html}${polling}`).get('/poll', (c) => c.text('')))
	try {
		const result = (await scrape(page, `${server.origin}/`)) as ScrapeResult
		expect(result.sources.find((source) => source.type === 'link')?.css).toBe(css)
		expect(result.coverage.total_stylesheets).toBe(2)
	} finally {
		await server.close()
	}
})

test('skips a page that robots.txt disallows without requesting it', async () => {
	const server = await start_server(
		site(page_html).get('/robots.txt', (c) => c.text(`User-agent: ${BOT_NAME}\nDisallow: /`)),
	)
	try {
		expect(await scrape(page, `${server.origin}/`)).toEqual({
			url: `${server.origin}/`,
			skip_reason: 'robots.txt',
		})
		expect(server.requests.map((request) => request.path)).toEqual(['/robots.txt'])
	} finally {
		await server.close()
	}
})

test.each([
	['<meta name="robots" content="NoIndex, follow">'],
	['<meta name="robots" content="none">'],
	[`<meta name="${BOT_NAME.toLowerCase()}" content="noindex">`],
])('skips a page with %s', async (meta) => {
	const server = await start_server(site(`${meta}${page_html}`))
	try {
		expect(await scrape(page, `${server.origin}/`)).toEqual({
			url: `${server.origin}/`,
			http_status: 200,
			skip_reason: 'robots-meta',
		})
	} finally {
		await server.close()
	}
})

test('still scrapes with a meta tag that does not disallow us', async () => {
	const meta = '<meta name="robots" content="nofollow"><meta name="googlebot" content="noindex">'
	const server = await start_server(site(`${meta}${page_html}`))
	try {
		const result = await scrape(page, `${server.origin}/`)
		expect(result).toHaveProperty('analysis')
	} finally {
		await server.close()
	}
})

const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
)

function assets_site() {
	return new Hono()
		.get('/', (c) =>
			c.html('<link rel="stylesheet" href="/assets.css"><a>x</a><img src="/pic.png" alt="">'),
		)
		.get('/assets.css', (c) =>
			c.body('@font-face { font-family: f; src: url(/font.woff2) }\na { font-family: f }\n', 200, {
				'content-type': 'text/css',
			}),
		)
		.get('/pic.png', (c) => c.body(png, 200, { 'content-type': 'image/png' }))
		.get('/other.png', (c) => c.body(png, 200, { 'content-type': 'image/png' }))
		.get('/font.woff2', (c) => c.body('', 200, { 'content-type': 'font/woff2' }))
}

test('does not request images or fonts', { timeout: 15_000 }, async () => {
	const server = await start_server(assets_site())
	try {
		await scrape(page, `${server.origin}/`)

		expect(server.requests.map((request) => request.path).toSorted()).toEqual([
			'/',
			'/assets.css',
			'/robots.txt',
		])
	} finally {
		await server.close()
	}
})

test('requests images again after scraping', { timeout: 15_000 }, async () => {
	const server = await start_server(assets_site())
	try {
		await scrape(page, `${server.origin}/`)
		const loaded = await page.evaluate(
			(src) =>
				new Promise<boolean>((resolve) => {
					const image = new Image()
					image.onload = () => resolve(true)
					image.onerror = () => resolve(false)
					image.src = src
				}),
			`${server.origin}/other.png`,
		)

		expect(loaded).toBe(true)
		expect(server.requests.map((request) => request.path)).toContain('/other.png')
	} finally {
		await server.close()
	}
})
