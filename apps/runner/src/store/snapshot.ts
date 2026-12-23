import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip as gzip_cb } from 'node:zlib'
import type { Db } from '../state/db.ts'
import type { R2Client } from './r2-client.ts'

const gzip = promisify(gzip_cb)

// Uploads a consistent copy of the database to `state/state-<time>.sqlite.gz`. A few MB, so every snapshot is
// kept: an older one is there when a newer one turns out to be wrong. Returns the key and the compressed size.
export async function snapshot_db(
	db: Db,
	client: R2Client,
	now = new Date(),
): Promise<{ key: string; bytes: number }> {
	const dir = await mkdtemp(join(tmpdir(), 'state-snapshot-'))
	try {
		const copy = join(dir, 'state.sqlite')
		// VACUUM INTO writes a compact copy while other connections keep working
		db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`)
		const body = await gzip(await readFile(copy))
		const key = `state/state-${now.toISOString().replaceAll(':', '-')}.sqlite.gz`
		await client.put(key, body, 'application/gzip')
		return { key, bytes: body.length }
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}
