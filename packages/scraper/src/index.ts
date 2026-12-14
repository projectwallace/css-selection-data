import { collect_css, track_css_responses } from '@projectwallace/css-scraper'
import type { Page, Route } from 'playwright'
import { summarize_analysis, type AnalysisSummary } from './analysis.ts'
import { summarize_coverage, type CoverageSummary } from './coverage.ts'
import { BOT_NAME, is_allowed_by_robots_txt, meta_disallows } from './robots.ts'

export { BOT_NAME, create_user_agent } from './robots.ts'

export type ScrapeResult = {
	url: string
	analysis: AnalysisSummary
	coverage: CoverageSummary
}

export type SkippedResult = {
	url: string
	skipped: 'robots.txt' | 'robots-meta'
}

export function is_skipped(result: ScrapeResult | SkippedResult): result is SkippedResult {
	return Object.hasOwn(result, 'skipped')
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

// CSS coverage is only available in Chromium. The page must use the user agent from create_user_agent().
export async function scrape(page: Page, url: string): Promise<ScrapeResult | SkippedResult> {
	const user_agent = await page.evaluate(() => navigator.userAgent)
	if (!user_agent.includes(BOT_NAME)) {
		throw new Error(`The page's user agent must include ${BOT_NAME}, see create_user_agent()`)
	}

	if (!(await is_allowed_by_robots_txt(page, url))) {
		return { url, skipped: 'robots.txt' }
	}

	await page.route('**/*', skip_heavy_resources)
	try {
		await page.coverage.startCSSCoverage()
		const css_responses = track_css_responses(page)
		await page.goto(url, { waitUntil: 'domcontentloaded' })
		if (await meta_disallows(page)) {
			await page.coverage.stopCSSCoverage()
			return { url, skipped: 'robots-meta' }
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
			analysis: summarize_analysis(css),
			coverage: summarize_coverage(coverage),
		}
	} finally {
		await page.unroute('**/*', skip_heavy_resources)
	}
}
