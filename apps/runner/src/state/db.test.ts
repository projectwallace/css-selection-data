import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { open_db } from './db.ts'

test('adds the columns that a database made earlier is missing', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'db-'))
	try {
		const path = join(dir, 'state.sqlite')
		const old = new DatabaseSync(path)
		old.exec(
			"CREATE TABLE sites (origin TEXT PRIMARY KEY, rank INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending') STRICT",
		)
		old.exec("INSERT INTO sites (origin, rank) VALUES ('https://a.test', 1000)")
		old.close()

		const db = open_db(path)
		expect(db.prepare('SELECT origin, position FROM sites').get()?.origin).toBe('https://a.test')
		const row = db.prepare('SELECT position, disk_bytes FROM sites').get()
		expect(row?.position).toBeFalsy()
		expect(row?.disk_bytes).toBeFalsy()
		// Opening it again is fine
		db.close()
		open_db(path).close()
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})
