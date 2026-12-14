import { defineCommand, runMain } from 'citty'
import { create_browser_pool } from './crawl/browser-pool.ts'
import { crawl_command } from './commands/crawl.ts'
import { list_command, view_command } from './commands/list.ts'
import { urls_command } from './commands/urls.ts'
import { DEFAULT_SOURCE } from './list/crux.ts'
import { create_reporter, type Reporter } from './ui/reporter.ts'

const DEFAULT_OUT = './data'

const out_arg = {
	type: 'string',
	description: 'Folder with the list, the database and the site folders',
	valueHint: 'dir',
	default: DEFAULT_OUT,
} as const

const limit_args = {
	'site-timeout': {
		type: 'string',
		description: 'Seconds one site may take',
		valueHint: 'seconds',
		default: '60',
	},
	'max-site-mb': {
		type: 'string',
		description: 'Largest site to store (CSS plus result) in MB; bigger ones are skipped',
		valueHint: 'mb',
		default: '256',
	},
} as const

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

// A problem with the arguments is one line, not a stack trace
async function report_errors(run: () => Promise<void>) {
	try {
		await run()
	} catch (error) {
		log(error instanceof Error ? error.message : String(error))
		process.exitCode = 1
	}
}

// The first signal stops cleanly, the second stops right now
function stop_on_signal(controller: AbortController, reporter: Reporter) {
	if (controller.signal.aborted) {
		reporter.log('Stopping right now')
		process.exit(130)
	}
	reporter.log(
		'Stopping: finishing the sites that are running. Press Ctrl-C again to stop right now.',
	)
	controller.abort()
}

const list_build = defineCommand({
	meta: { name: 'build', description: 'Build or extend the list of sites. Safe to run again.' },
	args: {
		out: out_arg,
		'max-rank': {
			type: 'string',
			description: 'Only sites up to this rank (CrUX ranks are 1000, 5000, 10000, ...)',
			valueHint: 'rank',
			default: '100000',
		},
		source: {
			type: 'string',
			description:
				'CrUX list to download, as a URL or a file (CSV with origin and rank, may be gzipped)',
			valueHint: 'url|file',
			default: DEFAULT_SOURCE,
		},
	},
	run: ({ args }) =>
		report_errors(async () => {
			await list_command({
				out: args.out,
				source: args.source,
				max_rank: whole_number('max-rank', args['max-rank'], 100_000),
				log,
			})
		}),
})

const list_view = defineCommand({
	meta: { name: 'view', description: 'Print the sites on the list, one "rank origin" per line' },
	args: {
		out: out_arg,
		limit: { type: 'string', description: 'Only the first sites', valueHint: 'n' },
	},
	run: ({ args }) =>
		report_errors(async () => {
			await view_command({
				out: args.out,
				limit: args.limit === undefined ? undefined : whole_number('limit', args.limit, 1),
				write: (text) => process.stdout.write(text),
				log,
			})
		}),
})

const list = defineCommand({
	meta: { name: 'list', description: 'The list of sites to scrape' },
	// Declared here too, so that `list --out ./data` finds its way to the default command
	args: { ...list_build.args, ...list_view.args },
	default: 'build',
	subCommands: { build: list_build, view: list_view },
})

const crawl = defineCommand({
	meta: {
		name: 'crawl',
		description:
			'Scrape the sites on the list. Stop any time with Ctrl-C and run it again to continue.',
	},
	args: {
		out: out_arg,
		concurrency: {
			type: 'string',
			description: 'Sites scraped at the same time',
			valueHint: 'n',
			default: '4',
		},
		limit: { type: 'string', description: 'Stop after this many sites', valueHint: 'n' },
		'min-free-gb': {
			type: 'string',
			description: 'Stop when the disk has less free space than this',
			valueHint: 'gb',
			default: '10',
		},
		...limit_args,
	},
	run: ({ args }) =>
		report_errors(async () => {
			const controller = new AbortController()
			const reporter = create_reporter({ stream: process.stderr })
			process.on('SIGINT', () => stop_on_signal(controller, reporter))
			process.on('SIGTERM', () => stop_on_signal(controller, reporter))
			const result = await crawl_command({
				out: args.out,
				concurrency: whole_number('concurrency', args.concurrency, 4),
				...(args.limit === undefined ? {} : { limit: whole_number('limit', args.limit, 1) }),
				min_free_gb: whole_number('min-free-gb', args['min-free-gb'], 10, 0),
				site_timeout_s: whole_number('site-timeout', args['site-timeout'], 60),
				max_site_mb: whole_number('max-site-mb', args['max-site-mb'], 256),
				signal: controller.signal,
				reporter,
			})
			if (result.reason === 'infra') {
				process.exitCode = 1
			}
		}),
})

const scrape = defineCommand({
	meta: {
		name: 'scrape',
		description:
			'Scrape the given URLs (default https://example.com). Writes one folder per site to --out, or prints JSON without it.',
	},
	args: {
		out: { type: 'string', description: 'Folder for the site folders', valueHint: 'dir' },
		...limit_args,
	},
	run: ({ args }) =>
		report_errors(async () => {
			const urls = args._.length > 0 ? args._ : ['https://example.com']
			const pages = create_browser_pool()
			try {
				const failed = await urls_command(urls, {
					...(args.out === undefined ? {} : { out: args.out }),
					pages,
					limits: {
						site_timeout_ms: whole_number('site-timeout', args['site-timeout'], 60) * 1000,
						max_site_bytes: whole_number('max-site-mb', args['max-site-mb'], 256) * 1024 * 1024,
					},
					log,
					write_stdout: (text) => process.stdout.write(text),
				})
				if (failed > 0) {
					process.exitCode = 1
				}
			} finally {
				await pages.close()
			}
		}),
})

const main = defineCommand({
	meta: {
		name: 'css-selection-runner',
		description: 'Scrape the CSS of the most visited sites and write it to disk',
	},
	subCommands: { list, crawl, scrape },
})

// `pnpm start https://example.com` scrapes that URL, as before there was a `scrape` command
const [first] = process.argv.slice(2)
const rawArgs = first?.startsWith('http') ? ['scrape', ...process.argv.slice(2)] : undefined

await runMain(main, rawArgs ? { rawArgs } : {})
// A browser that did not shut down cleanly must not keep the process alive (stdout is already flushed)
setTimeout(() => process.exit(), 1000).unref()
