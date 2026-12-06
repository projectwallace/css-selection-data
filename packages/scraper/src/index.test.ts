import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { BOT_NAME, create_user_agent, scrape, type ScrapeResult } from './index.ts'
import { start_server, type Route } from './test-server.ts'

let browser: Browser
let page: Page
let user_agent: string

beforeAll(async () => {
	browser = await chromium.launch()
	user_agent = await create_user_agent(browser)
	page = await (await browser.newContext({ userAgent: user_agent })).newPage()
})
afterAll(() => browser.close())

function html(body: string): Route {
	return { type: 'text/html', body }
}
function robots_txt(body: string): Route {
	return { type: 'text/plain', body }
}
const page_html =
	'<link rel="stylesheet" href="/app.css"><style>\np { margin: 0 }\n.never { margin: 1px }\n</style><a>x</a><p>y</p>'
const css: Route = { type: 'text/css', body: 'a { COLOR: RED }\n.unused {\n\tcolor: blue;\n}\n' }

test('scrapes analysis and coverage of a page', { timeout: 15_000 }, async () => {
	const server = await start_server({ '/': html(page_html), '/app.css': css })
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

test('skips a page that robots.txt disallows without requesting it', async () => {
	const server = await start_server({
		'/robots.txt': robots_txt(`User-agent: ${BOT_NAME}\nDisallow: /`),
		'/': html(page_html),
		'/app.css': css,
	})
	try {
		expect(await scrape(page, `${server.origin}/`)).toEqual({
			url: `${server.origin}/`,
			skipped: 'robots.txt',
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
	const server = await start_server({ '/': html(`${meta}${page_html}`), '/app.css': css })
	try {
		expect(await scrape(page, `${server.origin}/`)).toEqual({
			url: `${server.origin}/`,
			skipped: 'robots-meta',
		})
	} finally {
		await server.close()
	}
})

test('still scrapes with a meta tag that does not disallow us', async () => {
	const meta = '<meta name="robots" content="nofollow"><meta name="googlebot" content="noindex">'
	const server = await start_server({ '/': html(`${meta}${page_html}`), '/app.css': css })
	try {
		const result = await scrape(page, `${server.origin}/`)
		expect(result).toHaveProperty('analysis')
	} finally {
		await server.close()
	}
})

test('refuses to scrape without our user agent', async () => {
	const other = await browser.newPage()
	try {
		await expect(scrape(other, 'data:text/html,<p>x</p>')).rejects.toThrow(BOT_NAME)
	} finally {
		await other.close()
	}
})
