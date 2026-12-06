import { scrape_css } from '@projectwallace/css-scraper'
import type { Page, Route } from 'playwright'
import { summarize_analysis, type AnalysisSummary } from './analysis.ts'
import { summarize_coverage, type CoverageSummary } from './coverage.ts'

export type ScrapeResult = {
	url: string
	analysis: AnalysisSummary
	coverage: CoverageSummary
}

// Resources that don't affect the CSS we analyze
const SKIPPED_RESOURCE_TYPES = new Set([
	'image',
	'media',
	'font',
	'texttrack',
	'manifest',
	'ping',
	'cspviolationreport',
	'prefetch',
])

function skip_heavy_resources(route: Route) {
	return SKIPPED_RESOURCE_TYPES.has(route.request().resourceType())
		? route.abort()
		: route.fallback()
}

// CSS coverage is only available in Chromium
export async function scrape(page: Page, url: string): Promise<ScrapeResult> {
	await page.route('**/*', skip_heavy_resources)
	await page.coverage.startCSSCoverage()
	const sources = await scrape_css(page, url, { waitUntil: 'networkidle' }).finally(() =>
		page.unroute('**/*', skip_heavy_resources),
	)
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
