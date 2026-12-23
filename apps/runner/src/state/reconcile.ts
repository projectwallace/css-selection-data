import type { SiteStore } from '../store/site-store.ts'
import type { SiteQueue } from './queue.ts'

// The site folders (or archives in R2) are the source of truth for finished sites; the DB is the index. A crash
// between writing a site and updating its row (or a lost/rebuilt DB) leaves them out of step: heal that here.
// Sites whose row already has a result are not read, so a normal start reads nothing from the store.
export async function reconcile(
	queue: SiteQueue,
	store: SiteStore,
	leftover_min_age_ms?: number,
): Promise<{ adopted: number; cleaned: number }> {
	const cleaned = await store.clean_leftovers(leftover_min_age_ms)
	let adopted = 0
	const recorded = queue.recorded_folders()
	for await (const meta of store.list_meta((folder) => recorded.has(folder))) {
		// Failed folders are not final: those sites get retried
		if (meta.status !== 'failed' && queue.adopt(meta)) {
			adopted++
		}
	}
	return { adopted, cleaned }
}
