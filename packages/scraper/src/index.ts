import { scrape_css } from '@projectwallace/css-scraper'
import type { Page } from 'playwright'
import { summarize_analysis, type AnalysisSummary } from './analysis.ts'
import { summarize_coverage, type CoverageSummary } from './coverage.ts'

export type ScrapeResult = {
	url: string
	analysis: AnalysisSummary
	coverage: CoverageSummary
}

// CSS coverage is only available in Chromium
export async function scrape(page: Page, url: string): Promise<ScrapeResult> {
	await page.coverage.startCSSCoverage()
	// Playwright's overloaded `page.on()` does not satisfy css-scraper's narrower `PageLike` type,
	// but works at runtime (css-scraper's own tests cast the same way)
	const sources = await scrape_css(page as unknown as Parameters<typeof scrape_css>[0], url)
	const entries = await page.coverage.stopCSSCoverage()
	const coverage = entries.flatMap(({ url, text, ranges }) =>
		text === undefined ? [] : [{ url, text, ranges }],
	)
	// Analyze the CSS as shipped (scraped by css-scraper), not the prettified text of the coverage report
	const css = sources.map((source) => source.css).join('\n')
	return {
		url,
		analysis: summarize_analysis(css),
		coverage: summarize_coverage(coverage),
	}
}
