import { defineCommand, runMain } from 'citty'
import { create_browser_pool } from './crawl/browser-pool.ts'
import { crawl_command } from './commands/crawl.ts'
import { list_command, view_command } from './commands/list.ts'
import { sync_command, verify_command } from './commands/sync.ts'
import { urls_command } from './commands/urls.ts'
import { DEFAULT_SOURCE } from './list/crux.ts'
import { create_r2_client, type R2Client } from './store/r2-client.ts'
import { read_r2_config } from './store/r2-config.ts'
import { create_reporter, type Reporter } from './ui/reporter.ts'

// `sync` reads and gzips many sites at once; zlib and file reads share libuv's threadpool (4 threads by default).
// Read when the pool first starts, which is after this line.
process.env.UV_THREADPOOL_SIZE ??= '16'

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
		default: '20',
	},
	'max-site-mb': {
		type: 'string',
		description: 'Largest site to store (CSS plus result) in MB; bigger ones are skipped',
		valueHint: 'mb',
		default: '256',
	},
} as const

const store_arg = {
	store: {
		type: 'string',
		description:
			'Where the site files go: "r2" (the bucket in .env, one archive per site) or "disk" (<out>/sites)',
		valueHint: 'r2|disk',
		default: 'r2',
	},
} as const

// An R2 client for `--store r2`, undefined for `--store disk`
function store_client(store: string | undefined): R2Client | undefined {
	if (store === undefined || store === 'disk') {
		return undefined
	}
	if (store !== 'r2') {
		throw new Error(`--store must be "r2" or "disk", got "${store}"`)
	}
	try {
		return create_r2_client(read_r2_config())
	} catch (error) {
		throw new Error(`${error instanceof Error ? error.message : error}, or pass --store disk`)
	}
}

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
		retry: {
			type: 'boolean',
			description: 'Scrape sites that failed in an earlier run again',
			negativeDescription: 'Leave sites that failed in an earlier run alone',
			default: true,
		},
		'min-free-gb': {
			type: 'string',
			description: 'Stop when the disk has less free space than this',
			valueHint: 'gb',
			default: '10',
		},
		...limit_args,
		...store_arg,
	},
	run: ({ args }) =>
		report_errors(async () => {
			const r2 = store_client(args.store)
			const controller = new AbortController()
			const reporter = create_reporter({ stream: process.stderr })
			process.on('SIGINT', () => stop_on_signal(controller, reporter))
			process.on('SIGTERM', () => stop_on_signal(controller, reporter))
			const result = await crawl_command({
				out: args.out,
				concurrency: whole_number('concurrency', args.concurrency, 4),
				...(args.limit === undefined ? {} : { limit: whole_number('limit', args.limit, 1) }),
				min_free_gb: whole_number('min-free-gb', args['min-free-gb'], 10, 0),
				site_timeout_s: whole_number('site-timeout', args['site-timeout'], 20),
				max_site_mb: whole_number('max-site-mb', args['max-site-mb'], 256),
				retry: args.retry,
				signal: controller.signal,
				reporter,
				...(r2 ? { r2 } : {}),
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
		// Quick checks go to stdout or --out: R2 only when asked for
		store: {
			...store_arg.store,
			description: 'Set to "r2" to write to the bucket in .env',
			default: 'disk',
		},
	},
	run: ({ args }) =>
		report_errors(async () => {
			const r2 = store_client(args.store)
			const urls = args._.length > 0 ? args._ : ['https://example.com']
			const pages = create_browser_pool()
			try {
				const failed = await urls_command(urls, {
					...(args.out === undefined ? {} : { out: args.out }),
					...(r2 ? { r2 } : {}),
					pages,
					limits: {
						site_timeout_ms: whole_number('site-timeout', args['site-timeout'], 20) * 1000,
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

const sync = defineCommand({
	meta: {
		name: 'sync',
		description:
			'Upload the site folders in <out>/sites to R2, one archive per site. Safe to stop and run again.',
	},
	args: {
		out: out_arg,
		concurrency: {
			type: 'string',
			description: 'Sites read, packed and uploaded at the same time',
			valueHint: 'n',
			default: '16',
		},
		limit: { type: 'string', description: 'Upload at most this many sites', valueHint: 'n' },
		'dry-run': {
			type: 'boolean',
			description: 'Only count what would be uploaded',
			default: false,
		},
		verify: {
			type: 'string',
			description: 'Upload nothing: compare this many random sites in R2 with the folders on disk',
			valueHint: 'n',
		},
	},
	run: ({ args }) =>
		report_errors(async () => {
			const client = create_r2_client(read_r2_config())
			if (args.verify !== undefined) {
				const { mismatched } = await verify_command({
					out: args.out,
					client,
					count: whole_number('verify', args.verify, 1),
					log,
				})
				if (mismatched.length > 0) {
					process.exitCode = 1
				}
				return
			}
			const controller = new AbortController()
			function stop() {
				if (controller.signal.aborted) {
					log('Stopping right now')
					process.exit(130)
				}
				log(
					'Stopping: finishing the uploads that are running. Press Ctrl-C again to stop right now.',
				)
				controller.abort()
			}
			process.on('SIGINT', stop)
			process.on('SIGTERM', stop)
			const result = await sync_command({
				out: args.out,
				client,
				concurrency: whole_number('concurrency', args.concurrency, 16),
				...(args.limit === undefined ? {} : { limit: whole_number('limit', args.limit, 1) }),
				dry_run: args['dry-run'],
				signal: controller.signal,
				log,
			})
			const verb = args['dry-run'] ? 'would upload' : 'uploaded'
			log(
				`Done: ${result.folders} site folders, ${result.uploaded} ${verb}, ${result.up_to_date} already in R2, ${result.failed} failed`,
			)
			if (result.stopped !== undefined && result.stopped !== 'aborted') {
				log(`Stopped: ${result.stopped}. Run the command again to continue.`)
			}
			if (result.failed > 0 || (result.stopped !== undefined && result.stopped !== 'aborted')) {
				process.exitCode = 1
			}
		}),
})

const main = defineCommand({
	meta: {
		name: 'css-selection-runner',
		description: 'Scrape the CSS of the most visited sites and write it to disk or R2',
	},
	subCommands: { list, crawl, scrape, sync },
})

// `pnpm start https://example.com` scrapes that URL, as before there was a `scrape` command
const [first] = process.argv.slice(2)
const rawArgs = first?.startsWith('http') ? ['scrape', ...process.argv.slice(2)] : undefined

await runMain(main, rawArgs ? { rawArgs } : {})
// A browser that did not shut down cleanly must not keep the process alive (stdout is already flushed)
setTimeout(() => process.exit(), 1000).unref()
