import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Outcome, SiteMeta } from '../types.ts'
import { origin_to_slug } from './layout.ts'

export interface SiteStore {
	// Writes the whole site folder atomically: readers see the old folder or the new one, never half of it.
	// Returns the metadata as written, with the size of the CSS and JSON files (without `meta.json` itself).
	write(outcome: Outcome): Promise<SiteMeta>
	// Metadata of every finished site folder on disk
	list_meta(): AsyncIterable<SiteMeta>
	// Removes folders left behind by a crashed write. Returns how many. Recent ones may belong to a write that is
	// still running (another crawl on the same folder), so only folders older than `min_age_ms` go.
	clean_leftovers(min_age_ms?: number): Promise<number>
}

const SITES_DIR = 'sites'
const LEFTOVER = /^\.(tmp|old)-/

export function create_site_store(out: string): SiteStore {
	const sites = join(out, SITES_DIR)

	return {
		async write({ meta, files }) {
			const slug = origin_to_slug(meta.origin)
			const final = join(sites, slug)
			const suffix = `${slug}-${process.pid}-${randomBytes(4).toString('hex')}`
			const tmp = join(sites, `.tmp-${suffix}`)
			await mkdir(tmp, { recursive: true })
			try {
				let disk_bytes = 0
				if (files) {
					const index = files.sources.map(({ css: _css, ...source }, i) => ({
						file: `${i + 1}.css`,
						...source,
					}))
					const sources_json = JSON.stringify(index, undefined, 2)
					disk_bytes =
						Buffer.byteLength(sources_json) +
						Buffer.byteLength(files.result_json) +
						files.sources.reduce((sum, source) => sum + Buffer.byteLength(source.css), 0)
					await Promise.all([
						...files.sources.map((source, i) => writeFile(join(tmp, `${i + 1}.css`), source.css)),
						writeFile(join(tmp, 'sources.json'), sources_json),
						writeFile(join(tmp, 'result.json'), files.result_json),
					])
				}
				// meta.json goes last: a folder without it is incomplete
				const written: SiteMeta = { ...meta, disk_bytes }
				const handle = await open(join(tmp, 'meta.json'), 'w')
				try {
					await handle.writeFile(JSON.stringify(written, undefined, 2))
					await handle.sync()
				} finally {
					await handle.close()
				}

				// A re-scrape replaces an earlier (failed) folder: move that one aside first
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

		async *list_meta() {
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
				if (LEFTOVER.test(name)) {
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
