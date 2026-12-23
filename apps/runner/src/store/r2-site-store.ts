import { pack, read_meta } from './archive.ts'
import { site_key } from './layout.ts'
import type { R2Client } from './r2-client.ts'
import { site_files } from './site-files.ts'
import type { SiteStore } from './site-store.ts'

const PREFIX = 'sites/'
const SUFFIX = '.tar.gz'

// Every site is one object, `sites/<slug>.tar.gz`, with the same files as a folder on disk. One PUT per site keeps
// R2 cheap (it bills per request, not per byte sent) and is atomic: readers see the old archive or the new one.
export function create_r2_site_store(client: R2Client): SiteStore {
	return {
		async write(outcome) {
			const { files, meta } = site_files(outcome)
			const archive = await pack(files, Math.floor(Date.parse(meta.scraped_at) / 1000) || undefined)
			await client.put(site_key(meta.origin), archive, 'application/gzip')
			return meta
		},

		// Listing is cheap (1000 keys per request); reading an archive is a download. So only the sites the caller
		// does not know yet are read, which after a normal run is none of them.
		async *list_meta(skip) {
			for await (const { key } of client.list(PREFIX)) {
				if (!key.endsWith(SUFFIX)) {
					continue
				}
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
	}
}
