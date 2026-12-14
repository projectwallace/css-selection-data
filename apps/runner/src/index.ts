import { parseArgs } from 'node:util'
import { list_command, view_command } from './commands/list.ts'
import { DEFAULT_SOURCE } from './list/crux.ts'
import { run } from './run.ts'

const DEFAULT_OUT = './data'

const USAGE = `Usage:
  list [--out ./data] [--max-rank 100000] [--source <url|file>]
       Build or extend the list of sites in <dir>. Safe to run again.
  list view [--out ./data] [--limit <n>]
       Print the sites on the list, one "rank origin" per line.
  [url...]
       Scrape the given URLs (default https://example.com) and print the results as JSON.
`

function whole_number(name: string, value: string | undefined, fallback: number): number {
	if (value === undefined) {
		return fallback
	}
	const number = Number(value)
	if (!Number.isInteger(number) || number < 1) {
		throw new Error(`--${name} must be a whole number of at least 1, got "${value}"`)
	}
	return number
}

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			out: { type: 'string' },
			source: { type: 'string' },
			'max-rank': { type: 'string' },
			limit: { type: 'string' },
			help: { type: 'boolean', short: 'h' },
		},
	})
	if (values.help) {
		process.stdout.write(USAGE)
		return
	}

	if (positionals[0] === 'list') {
		const out = values.out ?? DEFAULT_OUT
		const [, subcommand, ...rest] = positionals
		if (subcommand === 'view' && rest.length === 0) {
			await view_command({
				out,
				...(values.limit === undefined ? {} : { limit: whole_number('limit', values.limit, 1) }),
				write: (text) => process.stdout.write(text),
				log: (message) => process.stderr.write(`${message}\n`),
			})
		} else if (subcommand === undefined) {
			await list_command({
				out,
				source: values.source ?? DEFAULT_SOURCE,
				max_rank: whole_number('max-rank', values['max-rank'], 100_000),
				log: (message) => process.stderr.write(`${message}\n`),
			})
		} else {
			throw new Error(`Unknown list command: ${positionals.slice(1).join(' ')}\n\n${USAGE}`)
		}
		return
	}

	const results = await run(positionals.length > 0 ? positionals : ['https://example.com'])
	// Placeholder: write the results to remote storage here (destination still to be decided)
	process.stdout.write(JSON.stringify(results, undefined, 2) + '\n')
}

try {
	await main()
} catch (error) {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
	process.exitCode = 1
}
