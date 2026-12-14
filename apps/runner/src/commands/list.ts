import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { load_list } from '../list/crux.ts'
import { open_db } from '../state/db.ts'
import { create_queue } from '../state/queue.ts'

export type ListOptions = {
	out: string
	source: string
	max_rank: number
	log: (message: string) => void
	fetch_fn?: typeof fetch
}

// Builds or extends the list of sites to scrape. Safe to run any time, also while a crawl is running.
export async function list_command(options: ListOptions): Promise<void> {
	await mkdir(options.out, { recursive: true })
	const db = open_db(join(options.out, 'state.sqlite'))
	try {
		const queue = create_queue(db, { lease_ms: 0, retry_before: 0 })
		options.log(`Reading the list from ${options.source} (rank <= ${options.max_rank})`)
		const { added, accepted, file } = await load_list({
			out: options.out,
			source: options.source,
			max_rank: options.max_rank,
			queue,
			...(options.fetch_fn ? { fetch_fn: options.fetch_fn } : {}),
		})
		options.log(
			`${accepted} origins in range (${file}), ${added} new, ${queue.stats().total} in total`,
		)
	} finally {
		db.close()
	}
}

export type ViewOptions = {
	out: string
	limit?: number | undefined
	write: (text: string) => void
	log: (message: string) => void
}

// Prints the sites on the list, one `rank<TAB>origin` per line, by rank
export async function view_command(options: ViewOptions): Promise<void> {
	const path = join(options.out, 'state.sqlite')
	// Opening a database that is not there would create an empty one
	await access(path).catch(() => {
		throw new Error(`No list in ${options.out}: run \`list\` first`)
	})
	const db = open_db(path)
	try {
		const queue = create_queue(db, { lease_ms: 0, retry_before: 0 })
		const sites = queue.list(options.limit)
		options.write(sites.map((site) => `${site.rank}\t${site.origin}\n`).join(''))
		options.log(`Showing ${sites.length} of ${queue.stats().total} sites`)
	} finally {
		db.close()
	}
}
