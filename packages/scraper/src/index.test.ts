import { chromium } from 'playwright'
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
		expect(result.analysis.colors).toMatchObject({ total: 2, unique: { red: 1, blue: 1 } })
	} finally {
		await browser.close()
	}
})
