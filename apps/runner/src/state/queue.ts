import type { Breakdown, ListEntry, QueueStats, Site, SiteMeta } from '../types.ts'
import { transaction, type Db } from './db.ts'

export const MAX_ATTEMPTS = 3

export interface SiteQueue {
	// Adds origins that are not known yet. Existing rows and their progress stay untouched, apart from a missing
	// position in the list file, which is filled in. Returns how many were added.
	upsert(rows: ListEntry[]): number
	// Hands out the next site and marks it as claimed (one attempt used), or undefined when nothing is left
	claim(): Site | undefined
	// Stores the result of a claimed site
	record(meta: SiteMeta): void
	// Gives a claimed site back. `refund` also returns the attempt (interrupted by us, not a failure of the site).
	release(origin: string, options: { refund: boolean }): void
	// Fills in the result of a site whose folder is on disk but whose row never got updated
	adopt(meta: SiteMeta): boolean
	// Folders of the sites that already have a result (success, skipped or failed): reconcile has nothing to learn
	// from those
	recorded_folders(): Set<string>
	// The sites on the list by rank, then their place in the list file. All of them without a limit.
	list(limit?: number): Site[]
	stats(): QueueStats
	// Why sites were skipped or failed
	breakdown(): Breakdown
}

export type QueueOptions = {
	// How long a claim stays valid. A crashed process' claims become available again after this.
	lease_ms: number
	// Failed sites are only retried when their last attempt started before this moment (i.e. in a later run)
	retry_before: number
	owner?: string
	now?: () => number
}

type Row = { origin: string; rank: number }

export function create_queue(db: Db, options: QueueOptions): SiteQueue {
	const now = options.now ?? Date.now
	const owner = options.owner ?? String(process.pid)

	const insert = db.prepare(
		`INSERT INTO sites (origin, rank, position) VALUES (?, ?, ?)
		ON CONFLICT (origin) DO UPDATE SET position = excluded.position WHERE sites.position IS NULL`,
	)
	const count = db.prepare('SELECT COUNT(*) AS n FROM sites')
	const select_list = db.prepare(
		'SELECT origin, rank FROM sites ORDER BY rank, position, origin LIMIT ?',
	)
	const select_pending = db.prepare(
		"SELECT origin, rank FROM sites WHERE status = 'pending' ORDER BY rank, position, origin LIMIT 1",
	)
	const select_retry = db.prepare(
		"SELECT origin, rank FROM sites WHERE status = 'failed' AND attempts < ? AND claimed_at < ? ORDER BY rank, position, origin LIMIT 1",
	)
	const select_expired = db.prepare(
		"SELECT origin, rank FROM sites WHERE status = 'claimed' AND attempts < ? AND claimed_at < ? ORDER BY rank, position, origin LIMIT 1",
	)
	const fail_exhausted = db.prepare(
		"UPDATE sites SET status = 'failed', error = 'abandoned: claim expired after the last attempt' WHERE status = 'claimed' AND attempts >= ? AND claimed_at < ?",
	)
	const claim_row = db.prepare(
		"UPDATE sites SET status = 'claimed', attempts = attempts + 1, claimed_at = ?, claimed_by = ? WHERE origin = ?",
	)
	const record_row =
		db.prepare(`UPDATE sites SET status = ?, http_status = ?, skip_reason = ?, error = ?,
		duration_ms = ?, scraped_at = ?, css_bytes = ?, stylesheet_count = ?, line_coverage_ratio = ?,
		byte_coverage_ratio = ?, folder = ?, disk_bytes = ?, claimed_by = NULL WHERE origin = ?`)
	const adopt_row =
		db.prepare(`UPDATE sites SET status = ?, http_status = ?, skip_reason = ?, error = ?,
		duration_ms = ?, scraped_at = ?, css_bytes = ?, stylesheet_count = ?, line_coverage_ratio = ?,
		byte_coverage_ratio = ?, folder = ?, disk_bytes = ?, claimed_by = NULL
		WHERE origin = ? AND status NOT IN ('success', 'skipped')`)
	const release_row = db.prepare(
		"UPDATE sites SET status = 'pending', attempts = MAX(attempts - ?, 0), claimed_by = NULL WHERE origin = ? AND status = 'claimed'",
	)

	// SQLite stores a missing value as NULL, and only accepts null for it
	function sql(value: string | number | undefined) {
		// oxlint-disable-next-line unicorn/no-null
		return value ?? null
	}

	function meta_values(meta: SiteMeta) {
		return [
			meta.status,
			sql(meta.http_status),
			sql(meta.skip_reason),
			sql(meta.error),
			meta.duration_ms,
			meta.scraped_at,
			meta.css_bytes,
			meta.stylesheet_count,
			sql(meta.line_coverage_ratio),
			sql(meta.byte_coverage_ratio),
			meta.folder,
			sql(meta.disk_bytes),
			meta.origin,
		] as const
	}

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

		claim() {
			return transaction(db, () => {
				const at = now()
				const expired_before = at - options.lease_ms
				fail_exhausted.run(MAX_ATTEMPTS, expired_before)
				const row = (select_pending.get() ??
					select_retry.get(MAX_ATTEMPTS, options.retry_before) ??
					select_expired.get(MAX_ATTEMPTS, expired_before)) as Row | undefined
				if (!row) {
					return undefined
				}
				claim_row.run(at, owner, row.origin)
				return { origin: row.origin, rank: row.rank }
			})
		},

		record(meta) {
			record_row.run(...meta_values(meta))
		},

		release(origin, { refund }) {
			release_row.run(refund ? 1 : 0, origin)
		},

		adopt(meta) {
			return Number(adopt_row.run(...meta_values(meta)).changes) > 0
		},

		recorded_folders() {
			const rows = db
				.prepare(
					"SELECT folder FROM sites WHERE status IN ('success', 'skipped', 'failed') AND folder IS NOT NULL",
				)
				.all()
			return new Set(rows.map((row) => String(row.folder)))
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
			const failed_final = Number(
				db
					.prepare("SELECT COUNT(*) AS n FROM sites WHERE status = 'failed' AND attempts >= ?")
					.get(MAX_ATTEMPTS)?.n ?? 0,
			)
			const retry_now = Number(
				db
					.prepare(
						"SELECT COUNT(*) AS n FROM sites WHERE status = 'failed' AND attempts < ? AND claimed_at < ?",
					)
					.get(MAX_ATTEMPTS, options.retry_before)?.n ?? 0,
			)
			const median = db
				.prepare(
					`SELECT duration_ms FROM sites WHERE status = 'success' AND duration_ms IS NOT NULL
					ORDER BY duration_ms LIMIT 1 OFFSET (SELECT COUNT(*) / 2 FROM sites WHERE status = 'success' AND duration_ms IS NOT NULL)`,
				)
				.get()
			return {
				total: [...counts.values()].reduce((sum, n) => sum + n, 0),
				pending: counts.get('pending') ?? 0,
				claimed: counts.get('claimed') ?? 0,
				success: counts.get('success') ?? 0,
				skipped: counts.get('skipped') ?? 0,
				failed: counts.get('failed') ?? 0,
				failed_final,
				retry_now,
				median_duration_ms: median ? Number(median.duration_ms) : undefined,
				disk_bytes: Number(
					db.prepare('SELECT COALESCE(SUM(disk_bytes), 0) AS n FROM sites').get()?.n ?? 0,
				),
			}
		},

		breakdown() {
			const skipped: Record<string, number> = {}
			for (const row of db
				.prepare(
					"SELECT COALESCE(skip_reason, 'other') AS reason, COUNT(*) AS n FROM sites WHERE status = 'skipped' GROUP BY reason",
				)
				.all()) {
				skipped[String(row.reason)] = Number(row.n)
			}
			// The error text is free-form: sort it into a few kinds a person can act on
			const failed: Record<string, number> = {}
			for (const row of db
				.prepare(
					`SELECT CASE
						WHEN error LIKE '%timed out%' OR error LIKE '%Timeout%' THEN 'timeout'
						WHEN error LIKE '%ERR_NAME_NOT_RESOLVED%' THEN 'dns'
						WHEN error LIKE '%ERR_CERT%' OR error LIKE '%ERR_SSL%' THEN 'tls'
						WHEN error LIKE '%ERR_CONNECTION%' OR error LIKE '%ERR_ADDRESS%' OR error LIKE '%ERR_TIMED_OUT%' THEN 'connection'
						WHEN error LIKE '%could not write%' THEN 'write'
						ELSE 'other' END AS kind, COUNT(*) AS n
					FROM sites WHERE status = 'failed' GROUP BY kind`,
				)
				.all()) {
				failed[String(row.kind)] = Number(row.n)
			}
			return { skipped, failed }
		},
	}
}
