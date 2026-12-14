import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { with_retry } from '../state/db.ts'
import type { SiteQueue } from '../state/queue.ts'
import type { ListEntry, Site } from '../types.ts'

// Monthly CrUX top list: a gzipped CSV with the header `origin,rank`, where rank is a bucket (1000, 5000, 10000, ...)
export const DEFAULT_SOURCE =
	'https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/global/current.csv.gz'

const CHUNK_SIZE = 10_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000

type Parsed = { sites: ListEntry[]; lines: number; malformed: number }

function parse_line(line: string, max_rank: number): Site | 'malformed' | 'out_of_range' {
	const comma = line.lastIndexOf(',')
	const rank = Number(line.slice(comma + 1))
	if (comma === -1 || !Number.isInteger(rank) || rank < 1) {
		return 'malformed'
	}
	if (rank > max_rank) {
		return 'out_of_range'
	}
	try {
		const url = new URL(line.slice(0, comma).trim().replaceAll(/^"|"$/g, ''))
		return url.protocol === 'https:' || url.protocol === 'http:'
			? { origin: url.origin, rank }
			: 'malformed'
	} catch {
		return 'malformed'
	}
}

// Reads the list and keeps the sites that rank within `max_rank`. Throws when the file does not look like the list,
// so a changed format or a broken download is noticed instead of silently producing an empty or wrong list.
export async function parse_crux(input: Readable, max_rank: number): Promise<Parsed> {
	const lines = createInterface({ input, crlfDelay: Infinity })
	const sites: ListEntry[] = []
	let header_seen = false
	let count = 0
	let malformed = 0
	for await (const raw of lines) {
		const line = raw.replace(/^﻿/, '').trim()
		if (!header_seen) {
			if (line.toLowerCase().replaceAll('"', '') !== 'origin,rank') {
				throw new Error(
					`Unexpected header in the CrUX list: "${line.slice(0, 80)}" (expected "origin,rank")`,
				)
			}
			header_seen = true
			continue
		}
		if (line === '') {
			continue
		}
		count++
		const site = parse_line(line, max_rank)
		if (site === 'malformed') {
			malformed++
		} else if (site !== 'out_of_range') {
			sites.push({ ...site, position: count })
		}
	}
	if (!header_seen) {
		throw new Error('The CrUX list is empty')
	}
	if (malformed > 100 && malformed / count > 0.01) {
		throw new Error(`The CrUX list looks broken: ${malformed} of ${count} lines are malformed`)
	}
	if (sites.length === 0) {
		throw new Error(`No origins with rank <= ${max_rank} in the CrUX list (${count} lines read)`)
	}
	return { sites, lines: count, malformed }
}

async function is_gzip(path: string): Promise<boolean> {
	const handle = await open(path, 'r')
	try {
		const { bytesRead, buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0)
		return bytesRead === 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
	} finally {
		await handle.close()
	}
}

async function read_file(path: string, max_rank: number): Promise<Parsed> {
	const file = createReadStream(path)
	if (await is_gzip(path)) {
		const gunzip = createGunzip()
		file.on('error', (error) => gunzip.destroy(error))
		return parse_crux(file.pipe(gunzip), max_rank)
	}
	return parse_crux(file, max_rank)
}

async function download(url: string, destination: string, fetch_fn: typeof fetch): Promise<void> {
	const response = await fetch_fn(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
	if (!response.ok || !response.body) {
		throw new Error(`Downloading ${url} failed: HTTP ${response.status}`)
	}
	await pipeline(
		Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
		createWriteStream(destination),
	)
}

export type LoadOptions = {
	out: string
	// A URL or a local file path
	source: string
	max_rank: number
	queue: SiteQueue
	fetch_fn?: typeof fetch
	now?: () => Date
}

export type LoadResult = { added: number; accepted: number; file: string }

// Idempotent: the download is cached per month, and sites that are already in the queue keep their progress
export async function load_list(options: LoadOptions): Promise<LoadResult> {
	const { out, source, max_rank, queue } = options
	let file = source
	let downloaded: string | undefined
	let parsed: Parsed
	if (/^https?:\/\//.test(source)) {
		const month = (options.now?.() ?? new Date()).toISOString().slice(0, 7)
		const cache = join(out, 'cache')
		file = join(cache, `crux-${month}.csv${source.endsWith('.gz') ? '.gz' : ''}`)
		const cached = await stat(file).then(
			() => true,
			() => false,
		)
		if (cached) {
			parsed = await read_file(file, max_rank)
		} else {
			await mkdir(cache, { recursive: true })
			downloaded = join(cache, `.download-${process.pid}`)
			try {
				await download(source, downloaded, options.fetch_fn ?? fetch)
				// Only a list that parses is kept, so a bad download never ends up in the cache
				parsed = await read_file(downloaded, max_rank)
				await rename(downloaded, file)
			} catch (error) {
				await rm(downloaded, { force: true })
				throw error
			}
		}
	} else {
		parsed = await read_file(source, max_rank)
	}

	let added = 0
	for (let i = 0; i < parsed.sites.length; i += CHUNK_SIZE) {
		const chunk = parsed.sites.slice(i, i + CHUNK_SIZE)
		added += await with_retry(() => queue.upsert(chunk))
	}
	return { added, accepted: parsed.sites.length, file }
}
