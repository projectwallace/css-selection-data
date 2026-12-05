import { scrape, type ScrapeResult } from '@projectwallace/css-selection-scraper'
import { chromium } from 'playwright'

export async function run(urls: string[]): Promise<ScrapeResult[]> {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		const results: ScrapeResult[] = []
		for (const url of urls) {
			results.push(await scrape(page, url))
		}
		return results
	} finally {
		await browser.close()
	}
}
