import { DatabaseSync } from 'node:sqlite'
import { sleep } from '../sleep.ts'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
	origin TEXT PRIMARY KEY,
	rank INTEGER NOT NULL,
	position INTEGER,
	status TEXT NOT NULL DEFAULT 'pending',
	attempts INTEGER NOT NULL DEFAULT 0,
	claimed_at INTEGER,
	claimed_by TEXT,
	http_status INTEGER,
	skip_reason TEXT,
	error TEXT,
	duration_ms INTEGER,
	scraped_at TEXT,
	css_bytes INTEGER,
	stylesheet_count INTEGER,
	line_coverage_ratio REAL,
	byte_coverage_ratio REAL,
	folder TEXT,
	disk_bytes INTEGER
) STRICT;
`

export type Db = DatabaseSync

export function open_db(path: string): Db {
	const db = new DatabaseSync(path)
	// WAL lets readers (an analyst, a second crawler) work while we write
	db.exec('PRAGMA journal_mode = WAL')
	db.exec('PRAGMA synchronous = NORMAL')
	db.exec('PRAGMA busy_timeout = 5000')
	db.exec(SCHEMA)
	// A database made before these columns existed
	const columns = new Set(
		db
			.prepare('PRAGMA table_info(sites)')
			.all()
			.map((column) => column.name),
	)
	for (const column of ['position', 'disk_bytes']) {
		if (!columns.has(column)) {
			db.exec(`ALTER TABLE sites ADD COLUMN ${column} INTEGER`)
		}
	}
	// Sites are handed out by rank, then by their place in the list file
	db.exec('DROP INDEX IF EXISTS sites_queue')
	db.exec('CREATE INDEX IF NOT EXISTS sites_order ON sites (status, rank, position, origin)')
	return db
}

function is_busy(error: unknown): boolean {
	const code = (error as { errstr?: string; message?: string }) ?? {}
	return /database is (locked|busy)|SQLITE_BUSY/i.test(`${code.errstr ?? ''} ${code.message ?? ''}`)
}

const RETRY_DELAYS_MS = [50, 200, 1000]

// Retries a synchronous DB call when another process holds the write lock for longer than busy_timeout
export async function with_retry<T>(operation: () => T): Promise<T> {
	for (const delay of RETRY_DELAYS_MS) {
		try {
			return operation()
		} catch (error) {
			if (!is_busy(error)) {
				throw error
			}
			await sleep(delay)
		}
	}
	return operation()
}

// A short write transaction. BEGIN IMMEDIATE takes the write lock up front, so two claimers never both read the same row.
export function transaction<T>(db: Db, operation: () => T): T {
	db.exec('BEGIN IMMEDIATE')
	try {
		const result = operation()
		db.exec('COMMIT')
		return result
	} catch (error) {
		try {
			db.exec('ROLLBACK')
		} catch {
			// The transaction is already gone; the original error matters more
		}
		throw error
	}
}
