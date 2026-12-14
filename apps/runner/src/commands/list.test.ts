import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { open_db } from '../state/db.ts'
import { list_command } from './list.ts'

function run_list(out: string, source: string, max_rank: number, messages: string[]) {
	return list_command({ out, source, max_rank, log: (message) => messages.push(message) })
}

test('builds the list in the output folder and can be repeated and extended', async () => {
	const out = await mkdtemp(join(tmpdir(), 'list-'))
	try {
		const source = join(out, 'list.csv')
		await writeFile(source, 'origin,rank\nhttps://a.test,1000\nhttps://b.test,5000\n')
		const messages: string[] = []
		await run_list(out, source, 1000, messages)
		await run_list(out, source, 1000, messages)
		await run_list(out, source, 5000, messages)
		expect(messages.filter((message) => message.includes('new'))).toEqual([
			expect.stringContaining('1 origins in range'),
			expect.stringContaining('0 new, 1 in total'),
			expect.stringContaining('1 new, 2 in total'),
		])
		const db = open_db(join(out, 'state.sqlite'))
		expect(db.prepare('SELECT COUNT(*) AS n FROM sites').get()).toEqual({ n: 2 })
		db.close()
		expect(await readFile(source, 'utf8')).toContain('a.test')
	} finally {
		await rm(out, { recursive: true, force: true })
	}
})
