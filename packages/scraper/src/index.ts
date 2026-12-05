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
	await page.goto(url, { waitUntil: 'networkidle' })
	const entries = await page.coverage.stopCSSCoverage()
	const coverage = entries.flatMap(({ url, text, ranges }) =>
		text === undefined ? [] : [{ url, text, ranges }],
	)
	// Analyze the CSS as the browser received it, not the prettified text of the coverage report
	const css = [...new Set(coverage.map((entry) => entry.text))].join('\n')
	return {
		url,
		analysis: summarize_analysis(css),
		coverage: summarize_coverage(coverage),
	}
}
