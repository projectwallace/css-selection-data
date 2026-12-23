import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip as gunzip_cb, gzip as gzip_cb } from 'node:zlib'
import type { SiteMeta } from '../types.ts'
import type { SiteFile } from './site-files.ts'

// A site as one object: its files in a gzipped tar (ustar), flat, without folders. Any `tar -xzf` reads it.
// Written by hand because the site files are this simple: regular files with short names.

const gzip = promisify(gzip_cb)
const gunzip = promisify(gunzip_cb)

const BLOCK = 512

function octal(value: number, length: number): string {
	// `length - 1` digits and a NUL
	return `${value.toString(8).padStart(length - 1, '0')}\0`
}

function header(name: string, size: number, mtime: number): Buffer {
	const block = Buffer.alloc(BLOCK)
	if (Buffer.byteLength(name) > 100) {
		throw new Error(`file name too long for the archive: ${name}`)
	}
	block.write(name, 0, 100, 'utf8')
	block.write(octal(0o644, 8), 100, 'ascii')
	block.write(octal(0, 8), 108, 'ascii')
	block.write(octal(0, 8), 116, 'ascii')
	block.write(octal(size, 12), 124, 'ascii')
	block.write(octal(mtime, 12), 136, 'ascii')
	// The checksum is counted with its own field as spaces
	block.write(' '.repeat(8), 148, 'ascii')
	block.write('0', 156, 'ascii')
	block.write('ustar\0', 257, 'ascii')
	block.write('00', 263, 'ascii')
	let sum = 0
	for (const byte of block) {
		sum += byte
	}
	block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
	return block
}

// Files in the order given. `mtime` is in seconds.
export async function pack(
	files: SiteFile[],
	mtime = Math.floor(Date.now() / 1000),
): Promise<Buffer> {
	const parts: Buffer[] = []
	for (const file of files) {
		const data = typeof file.data === 'string' ? Buffer.from(file.data) : file.data
		parts.push(header(file.name, data.length, mtime), data)
		const padding = (BLOCK - (data.length % BLOCK)) % BLOCK
		if (padding > 0) {
			parts.push(Buffer.alloc(padding))
		}
	}
	// Two empty blocks end the archive
	parts.push(Buffer.alloc(BLOCK * 2))
	return gzip(Buffer.concat(parts), { level: 6 })
}

function read_string(block: Buffer, offset: number, length: number): string {
	const field = block.subarray(offset, offset + length)
	const end = field.indexOf(0)
	return field.subarray(0, end === -1 ? length : end).toString('utf8')
}

// The regular files in a tar.gz, by name. Folders, links and pax headers are left out.
export async function unpack(archive: Buffer): Promise<Map<string, Buffer>> {
	const tar = await gunzip(archive)
	const files = new Map<string, Buffer>()
	let offset = 0
	while (offset + BLOCK <= tar.length) {
		const block = tar.subarray(offset, offset + BLOCK)
		if (block.every((byte) => byte === 0)) {
			break
		}
		const name = read_string(block, 0, 100)
		const prefix = read_string(block, 345, 155)
		const size = Number.parseInt(read_string(block, 124, 12).trim() || '0', 8)
		const type = read_string(block, 156, 1)
		offset += BLOCK
		if (offset + size > tar.length) {
			throw new Error('archive is cut short')
		}
		if (type === '0' || type === '') {
			files.set(prefix ? `${prefix}/${name}` : name, tar.subarray(offset, offset + size))
		}
		offset += Math.ceil(size / BLOCK) * BLOCK
	}
	return files
}

// The files of a site folder on disk, `meta.json` last, the same as a crawl writes them
export async function read_folder(dir: string): Promise<SiteFile[]> {
	const entries = await readdir(dir, { withFileTypes: true })
	const names = entries
		.filter((entry) => entry.isFile())
		.map((entry) => entry.name)
		.toSorted((a, b) => Number(a === 'meta.json') - Number(b === 'meta.json'))
	return Promise.all(names.map(async (name) => ({ name, data: await readFile(join(dir, name)) })))
}

export async function read_meta(archive: Buffer): Promise<SiteMeta> {
	const meta = (await unpack(archive)).get('meta.json')
	if (!meta) {
		throw new Error('archive has no meta.json')
	}
	return JSON.parse(meta.toString('utf8')) as SiteMeta
}
