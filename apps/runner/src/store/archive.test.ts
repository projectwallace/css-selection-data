import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { pack, read_folder, read_meta, unpack } from './archive.ts'

let dir: string
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'archive-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const files = [
	{ name: '1.css', data: 'a{color:red}' },
	{ name: '2.css', data: '' },
	{ name: 'result.json', data: Buffer.from('x'.repeat(1500)) },
	{ name: 'meta.json', data: '{"origin":"https://example.com","status":"success"}' },
]

test('unpacks what it packed, in order', async () => {
	const unpacked = await unpack(await pack(files))
	expect([...unpacked.keys()]).toEqual(['1.css', '2.css', 'result.json', 'meta.json'])
	expect(unpacked.get('1.css')?.toString()).toBe('a{color:red}')
	expect(unpacked.get('2.css')?.length).toBe(0)
	expect(unpacked.get('result.json')?.toString()).toBe('x'.repeat(1500))
})

test('the system tar reads it', async () => {
	await writeFile(join(dir, 'site.tar.gz'), await pack(files))
	execFileSync('tar', ['-xzf', 'site.tar.gz'], { cwd: dir })
	expect((await readdir(dir)).toSorted()).toEqual([
		'1.css',
		'2.css',
		'meta.json',
		'result.json',
		'site.tar.gz',
	])
	expect(await readFile(join(dir, 'result.json'), 'utf8')).toBe('x'.repeat(1500))
})

test('reads what the system tar wrote', async () => {
	await writeFile(join(dir, 'a.css'), 'p{margin:0}')
	execFileSync('tar', ['-czf', 'site.tar.gz', 'a.css'], { cwd: dir })
	const unpacked = await unpack(await readFile(join(dir, 'site.tar.gz')))
	expect(unpacked.get('a.css')?.toString()).toBe('p{margin:0}')
})

test('reads a folder with meta.json last, and the meta of an archive', async () => {
	await writeFile(join(dir, 'meta.json'), '{"status":"skipped"}')
	await writeFile(join(dir, '1.css'), 'a{}')
	expect((await read_folder(dir)).map((file) => file.name)).toEqual(['1.css', 'meta.json'])
	expect(await read_meta(await pack(await read_folder(dir)))).toEqual({ status: 'skipped' })
	await expect(read_meta(await pack([{ name: '1.css', data: 'a{}' }]))).rejects.toThrow(
		'no meta.json',
	)
})

test('refuses names that do not fit', async () => {
	await expect(pack([{ name: 'x'.repeat(101), data: '' }])).rejects.toThrow('too long')
})
