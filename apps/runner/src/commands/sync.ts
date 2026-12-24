import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { error_message } from '../crawl/outcomes.ts'
import { open_db } from '../state/db.ts'
import { pack, read_folder, unpack } from '../store/archive.ts'
import type { R2Client } from '../store/r2-client.ts'
import { snapshot_db } from '../store/snapshot.ts'
import { StoreUnavailableError } from '../store/store-error.ts'
import { format_bytes, format_count } from '../ui/format.ts'

export type SyncOptions = {
	out: string
	client: R2Client
	concurrency: number
	// Upload at most this many sites
	limit?: number
	// Only count what would be uploaded
	dry_run?: boolean
	signal: AbortSignal
	log: (message: string) => void
	// How often progress is logged
	progress_ms?: number
}

export type SyncResult = {
	// Folders of successful sites
	folders: number
	uploaded: number
	// Already in R2, and not changed on disk since
	up_to_date: number
	failed: number
	raw_bytes: number
	packed_bytes: number
	// Stopped early: aborted, or R2 could not be reached
	stopped?: string
}

const LEFTOVER = /^\./

function key_of(name: string): string {
	return `sites/${name}.tar.gz`
}

async function site_names(out: string): Promise<string[]> {
	try {
		return (await readdir(join(out, 'sites'))).filter((name) => !LEFTOVER.test(name)).toSorted()
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return []
		}
		throw error
	}
}

// When a successful folder was last written, or undefined for a folder without meta.json (unfinished) and for a
// skipped or failed site: those live in the DB only
async function written_at(folder: string): Promise<number | undefined> {
	try {
		const file = join(folder, 'meta.json')
		const [{ mtimeMs }, text] = await Promise.all([stat(file), readFile(file, 'utf8')])
		return (JSON.parse(text) as { status?: string }).status === 'success' ? mtimeMs : undefined
	} catch {
		return undefined
	}
}

// Uploads the folders of successful sites in `<out>/sites` to R2, one `sites/<slug>.tar.gz` per folder. Run it again
// any time: a folder that is already in R2 and did not change since is skipped, so it picks up where it stopped.
// Never deletes.
export async function sync_command(options: SyncOptions): Promise<SyncResult> {
	const { out, client, signal, log, limit } = options
	const names = await site_names(out)
	log(`Found ${format_count(names.length)} site folders in ${join(out, 'sites')}, listing R2...`)
	const remote = new Map<string, number>()
	for await (const object of client.list('sites/')) {
		remote.set(object.key, object.last_modified)
	}
	log(`${format_count(remote.size)} sites are in R2 already`)

	const result: SyncResult = {
		folders: 0,
		uploaded: 0,
		up_to_date: 0,
		failed: 0,
		raw_bytes: 0,
		packed_bytes: 0,
	}
	const started = Date.now()
	let next = 0
	let reserved = 0

	function stop(reason: string) {
		result.stopped ??= reason
	}

	function progress() {
		const seconds = (Date.now() - started) / 1000
		const rate = seconds > 0 ? result.uploaded / seconds : 0
		const ratio =
			result.packed_bytes > 0 ? (result.raw_bytes / result.packed_bytes).toFixed(1) : '-'
		log(
			`${format_count(next)}/${format_count(names.length)} folders · ${format_count(result.uploaded)} uploaded, ` +
				`${format_count(result.up_to_date)} up to date, ${format_count(result.failed)} failed · ` +
				`${format_bytes(result.raw_bytes)} → ${format_bytes(result.packed_bytes)} (${ratio}×) · ${rate.toFixed(1)} sites/s`,
		)
	}

	async function sync_one(name: string) {
		const folder = join(out, 'sites', name)
		const changed = await written_at(folder)
		if (changed === undefined) {
			return
		}
		result.folders++
		const key = key_of(name)
		const uploaded = remote.get(key)
		// R2 keeps the time of the upload: a folder written after that was scraped again
		if (uploaded !== undefined && uploaded >= changed) {
			result.up_to_date++
			return
		}
		if (limit !== undefined && reserved >= limit) {
			return
		}
		reserved++
		if (options.dry_run) {
			result.uploaded++
			return
		}
		try {
			const files = await read_folder(folder)
			const archive = await pack(files, Math.floor(changed / 1000))
			await client.put(key, archive, 'application/gzip')
			result.uploaded++
			result.raw_bytes += files.reduce((sum, file) => sum + file.data.length, 0)
			result.packed_bytes += archive.length
		} catch (error) {
			if (error instanceof StoreUnavailableError) {
				stop(error_message(error))
				return
			}
			result.failed++
			log(`could not upload ${name}: ${error_message(error)}`)
		}
	}

	async function worker() {
		while (next < names.length && result.stopped === undefined) {
			if (signal.aborted) {
				stop('aborted')
				return
			}
			if (limit !== undefined && reserved >= limit) {
				return
			}
			await sync_one(names[next++]!)
		}
	}

	const timer = setInterval(progress, options.progress_ms ?? 10_000)
	try {
		await Promise.all(Array.from({ length: options.concurrency }, () => worker()))
	} finally {
		clearInterval(timer)
	}
	progress()

	const db_path = join(out, 'state.sqlite')
	if (!options.dry_run && result.stopped === undefined && existsSync(db_path)) {
		const db = open_db(db_path)
		try {
			const { key, bytes } = await snapshot_db(db, client)
			log(`Saved a copy of the database to R2: ${key} (${format_bytes(bytes)})`)
		} catch (error) {
			log(`could not save a copy of the database to R2: ${error_message(error)}`)
		} finally {
			db.close()
		}
	}
	return result
}

export type VerifyOptions = {
	out: string
	client: R2Client
	// How many sites to check
	count: number
	log: (message: string) => void
	random?: () => number
}

// Downloads `count` random sites that are both on disk and in R2 and compares every file, byte for byte.
// Returns the folders that differ. Run it before deleting the local folders.
export async function verify_command(
	options: VerifyOptions,
): Promise<{ checked: number; mismatched: string[] }> {
	const { out, client, log, random = Math.random } = options
	const remote = new Set<string>()
	for await (const object of client.list('sites/')) {
		remote.add(object.key)
	}
	const candidates = (await site_names(out)).filter((name) => remote.has(key_of(name)))
	// Partial Fisher-Yates: the first `count` are a random sample
	const count = Math.min(options.count, candidates.length)
	for (let i = 0; i < count; i++) {
		const j = i + Math.floor(random() * (candidates.length - i))
		;[candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!]
	}

	const mismatched: string[] = []
	for (const name of candidates.slice(0, count)) {
		const [local, archive] = await Promise.all([
			read_folder(join(out, 'sites', name)),
			client.get(key_of(name)),
		])
		const problem = archive ? difference(local, await unpack(archive)) : 'missing in R2'
		if (problem) {
			mismatched.push(name)
			log(`${name}: ${problem}`)
		}
	}
	log(
		`Checked ${format_count(count)} sites: ${mismatched.length === 0 ? 'all identical' : `${mismatched.length} differ`}`,
	)
	return { checked: count, mismatched }
}

function difference(
	local: { name: string; data: string | Buffer }[],
	remote: Map<string, Buffer>,
): string | undefined {
	if (local.length !== remote.size) {
		return `${local.length} files on disk, ${remote.size} in R2`
	}
	for (const { name, data } of local) {
		const other = remote.get(name)
		if (!other) {
			return `${name} is missing in R2`
		}
		if (!other.equals(typeof data === 'string' ? Buffer.from(data) : data)) {
			return `${name} differs`
		}
	}
	return undefined
}
