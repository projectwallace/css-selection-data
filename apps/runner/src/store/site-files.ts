import type { Outcome, SiteMeta } from '../types.ts'

export type SiteFile = { name: string; data: string | Buffer }

// The files of one site, as both stores write them: `1.css`, `2.css`, ..., `sources.json`, `result.json`, and
// `meta.json` last (a folder or archive without it is incomplete). `disk_bytes` is the size of everything but
// `meta.json`, uncompressed, so it means the same for the disk and for R2.
export function site_files({ meta, files }: Outcome): { files: SiteFile[]; meta: SiteMeta } {
	const list: SiteFile[] = []
	let disk_bytes = 0
	if (files) {
		const index = files.sources.map(({ css: _css, ...source }, i) => ({
			file: `${i + 1}.css`,
			...source,
		}))
		list.push(
			...files.sources.map((source, i) => ({ name: `${i + 1}.css`, data: source.css })),
			{ name: 'sources.json', data: JSON.stringify(index, undefined, 2) },
			{ name: 'result.json', data: files.result_json },
		)
		disk_bytes = list.reduce((sum, file) => sum + Buffer.byteLength(file.data), 0)
	}
	const written: SiteMeta = { ...meta, disk_bytes }
	list.push({ name: 'meta.json', data: JSON.stringify(written, undefined, 2) })
	return { files: list, meta: written }
}
