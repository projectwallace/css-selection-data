import { str_equals } from '@projectwallace/css-parser/string-utils'
import type { Browser, Page } from 'playwright'
import robots_parser from 'robots-parser'

// Only letters, `_` and `-`: that is all a robots.txt product token can contain
export const BOT_NAME = 'ProjectWallaceCssSelectionScraper'
const BOT_VERSION = '0.1'
const BOT_INFO_URL = 'https://www.projectwallace.com/docs/css-selection-scraper'

// The browser's own user agent (so it is not blocked as an unknown client) with our details appended.
// The platform and Chrome version depend on the OS and the installed browser. For example, from
//   Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.8127.88 Safari/537.36
// this returns
//   Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.88 Safari/537.36 ProjectWallaceCssSelectionScraper/0.1 (+https://www.projectwallace.com/docs/css-selection-scraper)
export async function create_user_agent(browser: Browser): Promise<string> {
	const context = await browser.newContext()
	try {
		const page = await context.newPage()
		const browser_agent = await page.evaluate(() => navigator.userAgent)
		return `${browser_agent.replace('HeadlessChrome', 'Chrome')} ${BOT_NAME}/${BOT_VERSION} (+${BOT_INFO_URL})`
	} finally {
		await context.close()
	}
}

// A missing, failing or unreachable robots.txt is treated as allowed
export async function is_allowed_by_robots_txt(page: Page, url: string): Promise<boolean> {
	const { protocol, origin } = new URL(url)
	if (protocol !== 'http:' && protocol !== 'https:') {
		return true
	}

	const robots_url = `${origin}/robots.txt`
	try {
		const response = await page.request.get(robots_url, { timeout: 10_000 })
		if (!response.ok()) {
			return true
		}
		return robots_parser(robots_url, await response.text()).isAllowed(url, BOT_NAME) !== false
	} catch {
		return true
	}
}

// `<meta name="robots">` or `<meta name="<our name>">` with `none` or `noindex`
export async function meta_disallows(page: Page): Promise<boolean> {
	const contents = await page.evaluate((bot_name) => {
		const selector = `meta[name="robots" i], meta[name="${bot_name}" i]`
		return Array.from(
			document.querySelectorAll(selector),
			(meta) => meta.getAttribute('content') ?? '',
		)
	}, BOT_NAME)
	return contents.some((content) =>
		content.split(',').some((token) => {
			const directive = token.trim()
			return str_equals('none', directive) || str_equals('noindex', directive)
		}),
	)
}
