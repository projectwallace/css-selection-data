import { createHash } from 'node:crypto'

const MAX_SLUG_LENGTH = 200

// `https://www.example.com` -> `www.example.com`. Other schemes/ports stay visible, so different
// origins never share a folder: `http://example.com:8080` -> `example.com_8080.http`
export function origin_to_slug(origin: string): string {
	const url = new URL(origin)
	let slug = url.hostname.replaceAll(/[^a-z0-9.-]/g, '_')
	if (url.port !== '') {
		slug += `_${url.port}`
	}
	if (url.protocol === 'http:') {
		slug += '.http'
	}
	if (slug.length > MAX_SLUG_LENGTH) {
		const hash = createHash('sha1').update(origin).digest('hex').slice(0, 8)
		slug = `${slug.slice(0, MAX_SLUG_LENGTH - 9)}-${hash}`
	}
	return slug
}

export function site_folder(origin: string): string {
	return `sites/${origin_to_slug(origin)}`
}

// The object of a site in R2: its folder as one archive
export function site_key(origin: string): string {
	return `${site_folder(origin)}.tar.gz`
}
