import type { QueueStats, Site } from '../types.ts'
import { transaction, type Db } from './db.ts'

export interface SiteQueue {
	// Adds origins that are not known yet. Existing rows and their progress stay untouched. Returns how many were added.
	upsert(rows: Site[]): number
	stats(): QueueStats
}

export function create_queue(db: Db): SiteQueue {
	const insert = db.prepare('INSERT OR IGNORE INTO sites (origin, rank) VALUES (?, ?)')

	return {
		upsert(rows) {
			return transaction(db, () => {
				let added = 0
				for (const { origin, rank } of rows) {
					added += Number(insert.run(origin, rank).changes)
				}
				return added
			})
		},

		stats() {
			const counts = new Map<string, number>()
			for (const row of db
				.prepare('SELECT status, COUNT(*) AS n FROM sites GROUP BY status')
				.all()) {
				counts.set(String(row.status), Number(row.n))
			}
			return {
				total: [...counts.values()].reduce((sum, n) => sum + n, 0),
				pending: counts.get('pending') ?? 0,
			}
		},
	}
}
