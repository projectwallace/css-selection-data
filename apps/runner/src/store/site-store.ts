import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Outcome, SiteMeta } from '../types.ts'
import { origin_to_slug } from './layout.ts'
import { site_files } from './site-files.ts'

// Where the sites go: folders on disk (this file) or archives in R2 (`r2-site-store.ts`)
export interface SiteStore {
	// Writes the whole site atomically: readers see the old version or the new one, never half of it.
	// Returns the metadata as written, with the size of the CSS and JSON files (without `meta.json` itself).
	// Only successful sites are stored: skipped and failed ones live in the DB only, so for those this writes nothing.
	write(outcome: Outcome): Promise<SiteMeta>
	// Metadata of every finished site in the store. Sites whose folder (`sites/<slug>`) `skip` returns true for are
	// not read at all: reading them can be slow (R2) and the caller already knows them.
	list_meta(skip?: (folder: string) => boolean): AsyncIterable<SiteMeta>
	// Removes folders left behind by a crashed write. Returns how many. Recent ones may belong to a write that is
	// still running (another crawl on the same folder), so only folders older than `min_age_ms` go.
	clean_leftovers(min_age_ms?: number): Promise<number>
}

// Skipped and failed sites have no data worth keeping: their row in the DB says all there is to say
export function is_stored(outcome: Outcome): boolean {
	return outcome.meta.status === 'success'
}

const SITES_DIR = 'sites'
const LEFTOVER = /^\.(tmp|old)-/

export function create_site_store(out: string): SiteStore {
	const sites = join(out, SITES_DIR)

	return {
		async write(outcome) {
			if (!is_stored(outcome)) {
				return { ...outcome.meta, disk_bytes: 0 }
			}
			const slug = origin_to_slug(outcome.meta.origin)
			const final = join(sites, slug)
			const suffix = `${slug}-${process.pid}-${randomBytes(4).toString('hex')}`
			const tmp = join(sites, `.tmp-${suffix}`)
			await mkdir(tmp, { recursive: true })
			try {
				const { files, meta: written } = site_files(outcome)
				const last = files.pop()!
				await Promise.all(files.map((file) => writeFile(join(tmp, file.name), file.data)))
				// meta.json goes last: a folder without it is incomplete
				const handle = await open(join(tmp, last.name), 'w')
				try {
					await handle.writeFile(last.data)
					await handle.sync()
				} finally {
					await handle.close()
				}

				// A re-scrape replaces an earlier folder: move that one aside first
				const old = join(sites, `.old-${suffix}`)
				const replaced = await rename(final, old).then(
					() => true,
					(error: NodeJS.ErrnoException) => {
						if (error.code === 'ENOENT') {
							return false
						}
						throw error
					},
				)
				await rename(tmp, final)
				if (replaced) {
					await rm(old, { recursive: true, force: true })
				}
				return written
			} catch (error) {
				await rm(tmp, { recursive: true, force: true }).catch(() => {})
				throw error
			}
		},

		async *list_meta(skip) {
			let names: string[]
			try {
				names = await readdir(sites)
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					return
				}
				throw error
			}
			for (const name of names) {
				if (LEFTOVER.test(name) || skip?.(`${SITES_DIR}/${name}`)) {
					continue
				}
				try {
					yield JSON.parse(await readFile(join(sites, name, 'meta.json'), 'utf8')) as SiteMeta
				} catch {
					// Not a finished site folder (or unreadable): reconciliation ignores it
				}
			}
		},

		async clean_leftovers(min_age_ms = 10 * 60_000) {
			let names: string[]
			try {
				names = await readdir(sites)
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					return 0
				}
				throw error
			}
			let cleaned = 0
			for (const name of names.filter((name) => LEFTOVER.test(name))) {
				try {
					const { mtimeMs } = await stat(join(sites, name))
					// mtimeMs has sub-millisecond precision, Date.now() does not: a new folder could seem to be from the future
					if (Date.now() - Math.floor(mtimeMs) < min_age_ms) {
						continue
					}
					await rm(join(sites, name), { recursive: true, force: true })
					cleaned++
				} catch {
					// Gone already, or not ours to remove: leave it
				}
			}
			return cleaned
		},
	}
}
