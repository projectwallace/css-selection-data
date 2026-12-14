import { parseArgs } from 'node:util'
import { create_browser_pool } from './crawl/browser-pool.ts'
import { crawl_command } from './commands/crawl.ts'
import { list_command, view_command } from './commands/list.ts'
import { urls_command } from './commands/urls.ts'
import { DEFAULT_SOURCE } from './list/crux.ts'

const DEFAULT_OUT = './data'

const USAGE = `Usage:
  list  [--out ./data] [--max-rank 100000] [--source <url|file>]
        Build or extend the list of sites in <dir>. Safe to run again.
  list view [--out ./data] [--limit <n>]
        Print the sites on the list, one "rank origin" per line.
  crawl [--out ./data] [--concurrency 4] [--limit <n>] [--min-free-gb 10] [--site-timeout 60] [--max-site-mb 256]
        Scrape the sites on the list. Stop any time, run it again to continue.
  [--out <dir>] [url...]
        Scrape the given URLs (default https://example.com). Writes one folder per site to <dir>,
        or prints JSON to stdout without --out.
`

function whole_number(
	name: string,
	value: string | undefined,
	fallback: number,
	minimum = 1,
): number {
	if (value === undefined) {
		return fallback
	}
	const number = Number(value)
	if (!Number.isInteger(number) || number < minimum) {
		throw new Error(`--${name} must be a whole number of at least ${minimum}, got "${value}"`)
	}
	return number
}

function log(message: string) {
	process.stderr.write(`${message}\n`)
}

// The first signal stops cleanly, the second stops right now
function stop_on_signal(controller: AbortController) {
	if (controller.signal.aborted) {
		log('Stopping right now')
		process.exit(130)
	}
	log('Stopping: finishing the sites that are running. Press Ctrl-C again to stop right now.')
	controller.abort()
}

async function main(): Promise<number> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			out: { type: 'string' },
			source: { type: 'string' },
			'max-rank': { type: 'string' },
			concurrency: { type: 'string' },
			limit: { type: 'string' },
			'min-free-gb': { type: 'string' },
			'site-timeout': { type: 'string' },
			'max-site-mb': { type: 'string' },
			help: { type: 'boolean', short: 'h' },
		},
	})
	if (values.help) {
		process.stdout.write(USAGE)
		return 0
	}
	const [command, ...rest] = positionals
	const site_timeout_s = whole_number('site-timeout', values['site-timeout'], 60)
	const max_site_mb = whole_number('max-site-mb', values['max-site-mb'], 256)

	if (command === 'list' || command === 'crawl') {
		const out = values.out ?? DEFAULT_OUT
		if (command === 'list' && rest.length === 1 && rest[0] === 'view') {
			await view_command({
				out,
				limit: values.limit === undefined ? undefined : whole_number('limit', values.limit, 1),
				write: (text) => process.stdout.write(text),
				log,
			})
			return 0
		}
		if (rest.length > 0) {
			throw new Error(`Unexpected arguments: ${rest.join(' ')}`)
		}
		if (command === 'list') {
			await list_command({
				out,
				source: values.source ?? DEFAULT_SOURCE,
				max_rank: whole_number('max-rank', values['max-rank'], 100_000),
				log,
			})
			return 0
		}

		const controller = new AbortController()
		process.on('SIGINT', () => stop_on_signal(controller))
		process.on('SIGTERM', () => stop_on_signal(controller))
		const result = await crawl_command({
			out,
			concurrency: whole_number('concurrency', values.concurrency, 4),
			...(values.limit === undefined ? {} : { limit: whole_number('limit', values.limit, 0, 1) }),
			min_free_gb: whole_number('min-free-gb', values['min-free-gb'], 10, 0),
			site_timeout_s,
			max_site_mb,
			signal: controller.signal,
			log,
		})
		return result.reason === 'infra' ? 1 : 0
	}

	const pages = create_browser_pool()
	try {
		const failed = await urls_command(
			positionals.length > 0 ? positionals : ['https://example.com'],
			{
				...(values.out === undefined ? {} : { out: values.out }),
				pages,
				limits: {
					site_timeout_ms: site_timeout_s * 1000,
					max_site_bytes: max_site_mb * 1024 * 1024,
				},
				log,
				write_stdout: (text) => process.stdout.write(text),
			},
		)
		return failed > 0 ? 1 : 0
	} finally {
		await pages.close()
	}
}

try {
	process.exitCode = await main()
} catch (error) {
	log(error instanceof Error ? error.message : String(error))
	process.exitCode = 1
}
// A browser that did not shut down cleanly must not keep the process alive (stdout is already flushed)
setTimeout(() => process.exit(), 1000).unref()
