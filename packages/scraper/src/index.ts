import type { Page } from 'playwright'

export type SelectionData = {
	url: string
	selectors: string[]
}

export async function scrape(page: Page, url: string): Promise<SelectionData> {
	await page.goto(url)
	// Placeholder: collect the CSS of the page and extract its selectors here
	return { url, selectors: [] }
}
