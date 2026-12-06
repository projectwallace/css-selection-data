import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { BOT_NAME, create_user_agent, is_allowed_by_robots_txt } from './robots.ts'
import { start_server, type Route } from './test-server.ts'

let browser: Browser
let page: Page
let user_agent: string

beforeAll(async () => {
	browser = await chromium.launch()
	user_agent = await create_user_agent(browser)
	page = await (await browser.newContext({ userAgent: user_agent })).newPage()
})
afterAll(() => browser.close())

async function allowed(robots: Route | undefined, path = '/page') {
	const server = await start_server(robots ? { '/robots.txt': robots } : {})
	try {
		return await is_allowed_by_robots_txt(page, server.origin + path)
	} finally {
		await server.close()
	}
}

function text(body: string, status?: number): Route {
	return { type: 'text/plain', body, status }
}

test('user agent is the browser agent with our details appended', () => {
	expect(user_agent).toMatch(/^Mozilla\/5\.0 .* Chrome\/[\d.]+ /)
	expect(user_agent).not.toContain('Headless')
	expect(user_agent).toMatch(
		new RegExp(
			`${BOT_NAME}/1\\.0 \\(\\+https://www\\.projectwallace\\.com/docs/css-selection-scraper\\)$`,
		),
	)
})

test('allows when robots.txt allows', async () => {
	expect(await allowed(text('User-agent: *\nDisallow: /private'))).toBe(true)
})

test('disallows when robots.txt disallows everyone', async () => {
	expect(await allowed(text('User-agent: *\nDisallow: /'))).toBe(false)
})

test('only disallows the matching path', async () => {
	const robots = text('User-agent: *\nDisallow: /private')
	expect(await allowed(robots, '/private/page')).toBe(false)
	expect(await allowed(robots, '/public')).toBe(true)
})

test('a rule for our bot wins over the wildcard rule', async () => {
	expect(
		await allowed(text(`User-agent: *\nDisallow:\n\nUser-agent: ${BOT_NAME}\nDisallow: /`)),
	).toBe(false)
	expect(
		await allowed(text(`User-agent: *\nDisallow: /\n\nUser-agent: ${BOT_NAME}\nDisallow:`)),
	).toBe(true)
})

test('rules for other bots are ignored', async () => {
	expect(await allowed(text('User-agent: SomeOtherBot\nDisallow: /'))).toBe(true)
})

test('allows when robots.txt is missing, fails or times out', async () => {
	expect(await allowed(undefined)).toBe(true)
	expect(await allowed(text('User-agent: *\nDisallow: /', 500))).toBe(true)
	expect(await allowed({ ...text('User-agent: *\nDisallow: /'), delay: 11_000 })).toBe(true)
}, 20_000)

test('allows when the server is unreachable', async () => {
	expect(await is_allowed_by_robots_txt(page, 'http://127.0.0.1:1/page')).toBe(true)
})

test('allows URLs that have no robots.txt', async () => {
	expect(await is_allowed_by_robots_txt(page, 'data:text/html,<p>x</p>')).toBe(true)
})

test('requests robots.txt with our user agent', async () => {
	const server = await start_server({ '/robots.txt': text('') })
	try {
		await is_allowed_by_robots_txt(page, `${server.origin}/page`)
		expect(server.requests).toEqual([{ path: '/robots.txt', user_agent }])
	} finally {
		await server.close()
	}
})
