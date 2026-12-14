import type { ListEntry, QueueStats, Site } from '../types.ts'
import { transaction, type Db } from './db.ts'

export interface SiteQueue {
	// Adds origins that are not known yet. Existing rows and their progress stay untouched, apart from a missing
	// position in the list file, which is filled in. Returns how many were added.
	upsert(rows: ListEntry[]): number
	// The sites on the list by rank, then their place in the list file. All of them without a limit.
	list(limit?: number): Site[]
	stats(): QueueStats
}

export function create_queue(db: Db): SiteQueue {
	const insert = db.prepare(
		`INSERT INTO sites (origin, rank, position) VALUES (?, ?, ?)
		ON CONFLICT (origin) DO UPDATE SET position = excluded.position WHERE sites.position IS NULL`,
	)
	const count = db.prepare('SELECT COUNT(*) AS n FROM sites')
	const select_list = db.prepare(
		'SELECT origin, rank FROM sites ORDER BY rank, position, origin LIMIT ?',
	)

	return {
		upsert(rows) {
			return transaction(db, () => {
				const before = Number(count.get()?.n)
				for (const { origin, rank, position } of rows) {
					// A missing position is stored as NULL, which SQLite only accepts as null
					// oxlint-disable-next-line unicorn/no-null
					insert.run(origin, rank, position ?? null)
				}
				return Number(count.get()?.n) - before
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
