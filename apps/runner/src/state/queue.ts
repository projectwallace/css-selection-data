import type { QueueStats, Site } from '../types.ts'
import { transaction, type Db } from './db.ts'

export interface SiteQueue {
	// Adds origins that are not known yet. Existing rows and their progress stay untouched. Returns how many were added.
	upsert(rows: Site[]): number
	// The sites on the list by rank, then origin. All of them without a limit.
	list(limit?: number): Site[]
	stats(): QueueStats
}

export function create_queue(db: Db): SiteQueue {
	const insert = db.prepare('INSERT OR IGNORE INTO sites (origin, rank) VALUES (?, ?)')
	const select_list = db.prepare('SELECT origin, rank FROM sites ORDER BY rank, origin LIMIT ?')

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

		list(limit) {
			// A negative LIMIT means no limit in SQLite
			const rows = select_list.all(limit ?? -1)
			return rows.map((row) => ({ origin: String(row.origin), rank: Number(row.rank) }))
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
