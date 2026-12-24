import { pack, read_meta } from './archive.ts'
import { site_key } from './layout.ts'
import type { R2Client } from './r2-client.ts'
import { site_files } from './site-files.ts'
import { is_stored, type SiteStore } from './site-store.ts'

const PREFIX = 'sites/'
const SUFFIX = '.tar.gz'

// What is in the bucket, as far as this store has seen: the listing at the start (reconcile) plus its own uploads
export type R2Usage = {
	// Size of all site archives in the bucket
	stored_bytes: number
	sites: number
	// This run: the archives, and the size of the same files unpacked
	uploads: number
	uploaded_bytes: number
	raw_bytes: number
}

export type R2SiteStore = SiteStore & { usage(): R2Usage }

// Every site is one object, `sites/<slug>.tar.gz`, with the same files as a folder on disk. One PUT per site keeps
// R2 cheap (it bills per request, not per byte sent) and is atomic: readers see the old archive or the new one.
export function create_r2_site_store(client: R2Client): R2SiteStore {
	// Key → size, so a site that is uploaded again replaces its old size instead of adding to it
	const sizes = new Map<string, number>()
	let stored_bytes = 0
	let uploads = 0
	let uploaded_bytes = 0
	let raw_bytes = 0

	function track(key: string, size: number) {
		stored_bytes += size - (sizes.get(key) ?? 0)
		sizes.set(key, size)
	}

	return {
		async write(outcome) {
			if (!is_stored(outcome)) {
				return { ...outcome.meta, disk_bytes: 0 }
			}
			const { files, meta } = site_files(outcome)
			const archive = await pack(files, Math.floor(Date.parse(meta.scraped_at) / 1000) || undefined)
			const key = site_key(meta.origin)
			await client.put(key, archive, 'application/gzip')
			track(key, archive.length)
			uploads++
			uploaded_bytes += archive.length
			raw_bytes += files.reduce((sum, file) => sum + Buffer.byteLength(file.data), 0)
			return meta
		},

		// Listing is cheap (1000 keys per request); reading an archive is a download. So only the sites the caller
		// does not know yet are read, which after a normal run is none of them.
		async *list_meta(skip) {
			for await (const { key, size } of client.list(PREFIX)) {
				if (!key.endsWith(SUFFIX)) {
					continue
				}
				track(key, size)
				const folder = key.slice(0, -SUFFIX.length)
				if (skip?.(folder)) {
					continue
				}
				const archive = await client.get(key)
				if (!archive) {
					continue
				}
				try {
					yield await read_meta(archive)
				} catch {
					// Not a readable site archive: reconciliation ignores it
				}
			}
		},

		// An upload either happens or it does not: nothing is left behind
		async clean_leftovers() {
			return 0
		},

		usage() {
			return { stored_bytes, sites: sizes.size, uploads, uploaded_bytes, raw_bytes }
		},
	}
}
