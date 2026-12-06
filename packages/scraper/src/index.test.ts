import { chromium, type Page } from 'playwright'
import { expect, test } from 'vitest'
import { scrape } from './index.ts'

const html =
	'<link rel="stylesheet" href="/app.css"><style>\np { margin: 0 }\n.never { margin: 1px }\n</style><a>x</a><p>y</p>'
const css = 'a { COLOR: RED }\n.unused {\n\tcolor: blue;\n}\n'
const responses: Record<string, { contentType: string; body: string }> = {
	'https://site.test/': { contentType: 'text/html', body: html },
	'https://site.test/app.css': { contentType: 'text/css', body: css },
}

test('scrapes analysis and coverage of a page', { timeout: 15_000 }, async () => {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		await page.route('https://site.test/**', (route) =>
			route.fulfill(responses[route.request().url()]),
		)
		const result = await scrape(page, 'https://site.test/')

		expect(result.url).toBe('https://site.test/')
		expect(result.coverage.total_stylesheets).toBe(2)
		expect(result.coverage.stylesheets.map((sheet) => sheet.url).toSorted()).toEqual([
			'https://site.test/',
			'https://site.test/app.css',
		])
		expect(result.coverage.covered_lines).toBeGreaterThan(0)
		expect(result.coverage.covered_lines).toBeLessThan(result.coverage.total_lines)
		expect(result.analysis.colors).toMatchObject({
			total: 2,
			unique: { red: { count: 1 }, blue: { count: 1 } },
		})
	} finally {
		await browser.close()
	}
})

const assets_html = '<link rel="stylesheet" href="/assets.css"><a>x</a><img src="/pic.png" alt="">'
const assets_css = '@font-face { font-family: f; src: url(/font.woff2) }\na { font-family: f }\n'
const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
)

async function with_assets_page(
	run: (page: Page, fulfilled: string[]) => Promise<void>,
): Promise<void> {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		const fulfilled: string[] = []
		await page.route('https://site.test/**', (route) => {
			const url = route.request().url()
			fulfilled.push(url)
			const bodies: Record<string, { contentType: string; body: string | Buffer }> = {
				'https://site.test/': { contentType: 'text/html', body: assets_html },
				'https://site.test/assets.css': { contentType: 'text/css', body: assets_css },
				'https://site.test/pic.png': { contentType: 'image/png', body: png },
				'https://site.test/font.woff2': { contentType: 'font/woff2', body: '' },
			}
			return route.fulfill(bodies[url] ?? { contentType: 'image/png', body: png })
		})
		await run(page, fulfilled)
	} finally {
		await browser.close()
	}
}

test('does not request images or fonts', { timeout: 15_000 }, async () => {
	await with_assets_page(async (page, fulfilled) => {
		await scrape(page, 'https://site.test/')

		expect(fulfilled.toSorted()).toEqual(['https://site.test/', 'https://site.test/assets.css'])
	})
})

test('requests images again after scraping', { timeout: 15_000 }, async () => {
	await with_assets_page(async (page, fulfilled) => {
		await scrape(page, 'https://site.test/')
		const loaded = await page.evaluate(
			() =>
				new Promise<boolean>((resolve) => {
					const image = new Image()
					image.onload = () => resolve(true)
					image.onerror = () => resolve(false)
					image.src = 'https://site.test/other.png'
				}),
		)

		expect(loaded).toBe(true)
		expect(fulfilled).toContain('https://site.test/other.png')
	})
})
