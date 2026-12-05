import { chromium } from 'playwright'
import { expect, test } from 'vitest'
import { scrape } from './index.ts'

test('scrapes a page', { timeout: 15_000 }, async () => {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		const url = 'data:text/html,<style>a{color:red}</style><a>link</a>'
		expect(await scrape(page, url)).toEqual({ url, selectors: [] })
	} finally {
		await browser.close()
	}
})
