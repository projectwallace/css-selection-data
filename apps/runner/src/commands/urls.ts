import { run_site, type Limits, type PageSource } from '../crawl/site-run.ts'
import { site_folder } from '../store/layout.ts'
import type { R2Client } from '../store/r2-client.ts'
import { create_r2_site_store } from '../store/r2-site-store.ts'
import { create_site_store, type SiteStore } from '../store/site-store.ts'
import type { Outcome } from '../types.ts'

export type UrlsOptions = {
	// Writes one folder per site here. Without it the results go to stdout.
	out?: string
	// Writes one archive per site to this R2 bucket instead (takes precedence over `out`)
	r2?: R2Client
	pages: PageSource
	limits: Limits
	log: (message: string) => void
	write_stdout: (text: string) => void
}

function report(url: string, { meta }: Outcome): string | undefined {
	if (meta.status === 'skipped') {
		return `skipped ${url} (${meta.skip_reason})`
	}
	if (meta.status === 'failed') {
		return `failed ${url} (${meta.error})`
	}
	return undefined
}

// Scrapes the given URLs one by one. Returns how many failed.
export async function urls_command(urls: string[], options: UrlsOptions): Promise<number> {
	let store: SiteStore | undefined
	if (options.r2) {
		store = create_r2_site_store(options.r2)
	} else if (options.out !== undefined) {
		store = create_site_store(options.out)
	}
	const results: unknown[] = []
	const seen = new Set<string>()
	let failed = 0
	for (const url of urls) {
		let origin: string
		try {
			origin = new URL(url).origin
			if (store) {
				site_folder(origin)
			}
		} catch {
			options.log(`failed ${url} (${store ? 'not an http(s) URL' : 'not a URL'})`)
			failed++
			continue
		}
		// Folders are per origin, so a second page of the same origin would overwrite the first
		if (store && seen.has(origin)) {
			options.log(`skipped ${url} (another URL of ${origin} is already written)`)
			continue
		}
		seen.add(origin)

		const outcome = await run_site({ origin, rank: 0 }, options.pages, options.limits, { url })
		const message = report(url, outcome)
		if (message) {
			options.log(message)
		}
		if (outcome.meta.status === 'failed') {
			failed++
		}
		if (store) {
			await store.write(outcome)
		} else if (outcome.files) {
			results.push({
				url,
				http_status: outcome.meta.http_status,
				...JSON.parse(outcome.files.result_json),
			})
		}
	}
	if (!store) {
		options.write_stdout(JSON.stringify(results, undefined, 2) + '\n')
	}
	return failed
}
