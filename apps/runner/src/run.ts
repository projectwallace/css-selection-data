import {
	create_user_agent,
	is_skipped,
	scrape,
	type ScrapeResult,
} from '@projectwallace/css-selection-scraper'
import { chromium } from 'playwright'

export async function run(urls: string[]): Promise<ScrapeResult[]> {
	const browser = await chromium.launch()
	try {
		const context = await browser.newContext({ userAgent: await create_user_agent(browser) })
		const page = await context.newPage()
		const results: ScrapeResult[] = []
		for (const url of urls) {
			const result = await scrape(page, url)
			if (is_skipped(result)) {
				process.stderr.write(`skipped ${result.url} (${result.skip_reason})\n`)
			} else {
				results.push(result)
			}
		}
		return results
	} finally {
		await browser.close()
	}
}
