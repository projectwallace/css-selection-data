import { collect_css, track_css_responses, type CSSSource } from '@projectwallace/css-scraper'
import type { Page, Route } from 'playwright'
import { summarize_analysis, type AnalysisSummary } from './analysis.ts'
import { summarize_coverage, type CoverageSummary } from './coverage.ts'
import { is_allowed_by_robots_txt, meta_disallows } from './robots.ts'

export { BOT_NAME, create_user_agent } from './robots.ts'

export type { CSSSource }

export type ScrapeResult = {
	url: string
	// Status of the main document response. Missing when the navigation produced no response (e.g. a data: URL).
	http_status: number | undefined
	// The CSS as collected by css-scraper, one entry per stylesheet
	sources: CSSSource[]
	analysis: AnalysisSummary
	coverage: CoverageSummary
}

export type SkippedResult = {
	url: string
	skip_reason: 'robots.txt' | 'robots-meta'
	// Only known when the page itself was requested (`robots-meta`)
	http_status?: number
}

export function is_skipped(result: ScrapeResult | SkippedResult): result is SkippedResult {
	return Object.hasOwn(result, 'skip_reason')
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

// CSS coverage is only available in Chromium. Create the page with the user agent from create_user_agent().
export async function scrape(page: Page, url: string): Promise<ScrapeResult | SkippedResult> {
	if (!(await is_allowed_by_robots_txt(page, url))) {
		return { url, skip_reason: 'robots.txt' }
	}

	await page.route('**/*', skip_heavy_resources)
	try {
		await page.coverage.startCSSCoverage()
		const css_responses = track_css_responses(page)
		const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
		const http_status = response?.status()
		if (await meta_disallows(page)) {
			await page.coverage.stopCSSCoverage()
			return { url, http_status, skip_reason: 'robots-meta' }
		}
		await page.waitForLoadState('networkidle')
		const sources = await collect_css(page, css_responses)
		const entries = await page.coverage.stopCSSCoverage()
		const coverage = entries.flatMap(({ url, text, ranges }) =>
			text === undefined ? [] : [{ url, text, ranges }],
		)
		// Analyze the CSS as shipped (scraped by css-scraper), not the prettified text of the coverage report
		const css = sources.map((source) => source.css).join('\n')
		return {
			url,
			http_status,
			sources,
			analysis: summarize_analysis(css),
			coverage: summarize_coverage(coverage),
		}
	} finally {
		await page.unroute('**/*', skip_heavy_resources)
	}
}
