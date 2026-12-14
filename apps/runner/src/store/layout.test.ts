import { expect, test } from 'vitest'
import { origin_to_slug, site_folder } from './layout.ts'

test('uses the hostname for https origins', () => {
	expect(origin_to_slug('https://www.example.com')).toBe('www.example.com')
	expect(site_folder('https://example.com')).toBe('sites/example.com')
})

test('keeps port and http scheme so origins do not collide', () => {
	expect(origin_to_slug('http://example.com')).toBe('example.com.http')
	expect(origin_to_slug('https://example.com:8443')).toBe('example.com_8443')
	expect(origin_to_slug('http://127.0.0.1:3000')).toBe('127.0.0.1_3000.http')
})

test('uses the punycode hostname for international domains', () => {
	expect(origin_to_slug('https://bücher.example')).toBe('xn--bcher-kva.example')
})

test('shortens very long names with a stable hash', () => {
	const origin = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`
	const slug = origin_to_slug(origin)
	expect(slug.length).toBeLessThanOrEqual(200)
	expect(slug).toBe(origin_to_slug(origin))
	expect(slug).not.toBe(origin_to_slug(origin.replace('.com', '.org')))
})
