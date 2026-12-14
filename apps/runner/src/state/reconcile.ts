import type { SiteStore } from '../store/site-store.ts'
import type { SiteQueue } from './queue.ts'

// The site folders are the source of truth for finished sites; the DB is the index. A crash between
// writing a folder and updating its row (or a lost/rebuilt DB) leaves them out of step: heal that here.
export async function reconcile(
	queue: SiteQueue,
	store: SiteStore,
	leftover_min_age_ms?: number,
): Promise<{ adopted: number; cleaned: number }> {
	const cleaned = await store.clean_leftovers(leftover_min_age_ms)
	let adopted = 0
	for await (const meta of store.list_meta()) {
		// Failed folders are not final: those sites get retried
		if (meta.status !== 'failed' && queue.adopt(meta)) {
			adopted++
		}
	}
	return { adopted, cleaned }
}
