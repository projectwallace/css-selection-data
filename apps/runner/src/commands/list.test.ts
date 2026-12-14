import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { open_db } from '../state/db.ts'
import { list_command, view_command } from './list.ts'

function run_list(out: string, source: string, max_rank: number, messages: string[]) {
	return list_command({ out, source, max_rank, log: (message) => messages.push(message) })
}

function run_view(out: string, limit: number | undefined, written: string[], logged: string[]) {
	return view_command({
		out,
		limit,
		write: (text) => written.push(text),
		log: (message) => logged.push(message),
	})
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

test('views the list by rank, with an optional limit', async () => {
	const out = await mkdtemp(join(tmpdir(), 'list-view-'))
	try {
		const source = join(out, 'list.csv')
		await writeFile(
			source,
			'origin,rank\nhttps://b.test,5000\nhttps://a.test,1000\nhttps://c.test,1000\n',
		)
		await run_list(out, source, 5000, [])

		const written: string[] = []
		const logged: string[] = []
		await run_view(out, undefined, written, logged)
		await run_view(out, 2, written, logged)
		expect(written).toEqual([
			'1000\thttps://a.test\n1000\thttps://c.test\n5000\thttps://b.test\n',
			'1000\thttps://a.test\n1000\thttps://c.test\n',
		])
		expect(logged).toEqual(['Showing 3 of 3 sites', 'Showing 2 of 3 sites'])
	} finally {
		await rm(out, { recursive: true, force: true })
	}
})

test('viewing without a list fails and does not create one', async () => {
	const out = await mkdtemp(join(tmpdir(), 'list-view-'))
	try {
		await expect(view_command({ out, write: () => {}, log: () => {} })).rejects.toThrow(
			/run `list` first/,
		)
		expect(await readdir(out)).toEqual([])
	} finally {
		await rm(out, { recursive: true, force: true })
	}
})
