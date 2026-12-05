import { scrape, type SelectionData } from '@projectwallace/css-selection-scraper'
import { chromium } from 'playwright'

export async function run(urls: string[]): Promise<SelectionData[]> {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		const results: SelectionData[] = []
		for (const url of urls) {
			results.push(await scrape(page, url))
		}
		return results
	} finally {
		await browser.close()
	}
}
