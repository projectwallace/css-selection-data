import { chromium, type Browser } from 'playwright'
import { expect, test } from 'vitest'
import { sleep } from '../sleep.ts'
import { create_browser_pool } from './browser-pool.ts'

function counting_launch() {
	const browsers: Browser[] = []
	return {
		browsers,
		launch: async () => {
			const browser = await chromium.launch()
			browsers.push(browser)
			return browser
		},
	}
}

test(
	'hands out pages with our user agent, each in its own context',
	{ timeout: 20_000 },
	async () => {
		const { launch, browsers } = counting_launch()
		const pool = create_browser_pool({ launch })
		try {
			const [a, b] = await Promise.all([pool.open(), pool.open()])
			expect(browsers).toHaveLength(1)
			expect(a.page.context()).not.toBe(b.page.context())
			expect(await a.page.evaluate(() => navigator.userAgent)).toContain(
				'ProjectWallaceCssSelectionScraper',
			)
			await a.close()
			await a.close() // closing twice is harmless
			await b.close()
		} finally {
			await pool.close()
		}
	},
)

test(
	'replaces the browser after recycle_after pages and closes the old one when it is idle',
	{ timeout: 20_000 },
	async () => {
		const { launch, browsers } = counting_launch()
		const pool = create_browser_pool({ launch, recycle_after: 2 })
		try {
			const first = await pool.open()
			const second = await pool.open()
			const third = await pool.open()
			expect(browsers).toHaveLength(2)
			// The first browser is still busy until its pages are closed
			expect(browsers[0]!.isConnected()).toBe(true)
			await first.close()
			await second.close()
			await sleep(200)
			expect(browsers[0]!.isConnected()).toBe(false)
			expect(browsers[1]!.isConnected()).toBe(true)
			await third.close()
		} finally {
			await pool.close()
		}
	},
)

test('launches a new browser after a crash', { timeout: 20_000 }, async () => {
	const { launch, browsers } = counting_launch()
	const pool = create_browser_pool({ launch })
	try {
		const session = await pool.open()
		await browsers[0]!.close()
		await session.close().catch(() => {})
		const next = await pool.open()
		expect(browsers).toHaveLength(2)
		await next.close()
	} finally {
		await pool.close()
	}
})

test(
	'restart kills running pages and the next page gets a new browser',
	{ timeout: 20_000 },
	async () => {
		const { launch, browsers } = counting_launch()
		const pool = create_browser_pool({ launch })
		try {
			const stuck = await pool.open()
			await pool.restart()
			await expect(stuck.page.evaluate(() => 1)).rejects.toThrow(
				/closed|disconnected|crashed|Target/i,
			)
			const next = await pool.open()
			expect(browsers).toHaveLength(2)
			await next.close()
		} finally {
			await pool.close()
		}
	},
)

test('a browser that cannot start rejects open() and the next call tries again', async () => {
	let attempts = 0
	const pool = create_browser_pool({
		launch: async () => {
			attempts++
			throw new Error('no chromium')
		},
	})
	await expect(pool.open()).rejects.toThrow('no chromium')
	await expect(pool.open()).rejects.toThrow('no chromium')
	expect(attempts).toBe(2)
})
