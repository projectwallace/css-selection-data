import { create_user_agent } from '@projectwallace/css-selection-scraper'
import { chromium, type Browser } from 'playwright'
import type { PageSession, PageSource } from './site-run.ts'

export interface BrowserPool extends PageSource {
	// Kills the current browser, failing whatever is running in it. The next open() starts a new one.
	restart(): Promise<void>
	close(): Promise<void>
}

export type BrowserPoolOptions = {
	launch?: () => Promise<Browser>
	// A browser is replaced after this many pages: long-lived browsers grow and slow down
	recycle_after?: number
}

type Generation = { browser: Browser; active: number; uses: number; retired: boolean }

export function create_browser_pool(options: BrowserPoolOptions = {}): BrowserPool {
	// Playwright would close the browser on SIGINT and exit, failing the sites that are running. We shut down
	// in an orderly way ourselves (see the abort signal of the worker pool).
	const launch =
		options.launch ??
		(() => chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }))
	const recycle_after = options.recycle_after ?? 500
	let current: Generation | undefined
	let launching: Promise<Generation> | undefined
	let user_agent: string | undefined

	function usable(generation: Generation) {
		return (
			!generation.retired && generation.uses < recycle_after && generation.browser.isConnected()
		)
	}

	// A retired browser closes as soon as its last page is done
	function retire(generation: Generation) {
		generation.retired = true
		if (generation.active === 0) {
			void generation.browser.close().catch(() => {})
		}
	}

	async function launch_generation(): Promise<Generation> {
		const browser = await launch()
		const generation: Generation = { browser, active: 0, uses: 0, retired: false }
		// A crashed browser must never be handed out again
		browser.on('disconnected', () => {
			generation.retired = true
		})
		try {
			// Every browser is the same build, so the user agent is only looked up once
			user_agent ??= await create_user_agent(browser)
		} catch (error) {
			await browser.close().catch(() => {})
			throw error
		}
		return generation
	}

	async function get_generation(): Promise<Generation> {
		if (current && usable(current)) {
			return current
		}
		if (current) {
			retire(current)
			current = undefined
		}
		launching ??= launch_generation().finally(() => {
			launching = undefined
		})
		current = await launching
		return current
	}

	return {
		async open(): Promise<PageSession> {
			const generation = await get_generation()
			generation.uses++
			generation.active++
			function release() {
				generation.active--
				if (generation.retired && generation.active === 0) {
					void generation.browser.close().catch(() => {})
				}
			}
			try {
				const context = await generation.browser.newContext({ userAgent: user_agent })
				const page = await context.newPage()
				let closed = false
				return {
					page,
					async close() {
						if (closed) {
							return
						}
						closed = true
						try {
							await context.close()
						} finally {
							release()
						}
					},
				}
			} catch (error) {
				release()
				throw error
			}
		},

		async restart() {
			const generation = current
			current = undefined
			if (generation) {
				generation.retired = true
				await generation.browser.close().catch(() => {})
			}
		},

		async close() {
			await launching?.then(
				(generation) => retire(generation),
				() => {},
			)
			if (current) {
				const generation = current
				current = undefined
				generation.retired = true
				await generation.browser.close().catch(() => {})
			}
		},
	}
}
