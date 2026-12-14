import { Hono } from 'hono'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { start_server } from '../test-server.ts'
import { create_browser_pool } from '../crawl/browser-pool.ts'
import { urls_command, type UrlsOptions } from './urls.ts'

const pages = create_browser_pool()
afterAll(() => pages.close())

function setup(overrides: Partial<UrlsOptions> = {}) {
	const logs: string[] = []
	const stdout: string[] = []
	const options: UrlsOptions = {
		pages,
		limits: { site_timeout_ms: 10_000, max_site_bytes: 256 * 1024 * 1024 },
		log: (message) => logs.push(message),
		write_stdout: (text) => stdout.push(text),
		...overrides,
	}
	return { options, logs, stdout }
}

test('prints the results of every url to stdout', { timeout: 20_000 }, async () => {
	const urls = [
		'data:text/html,<style>a{color:red}</style><a>one</a>',
		'data:text/html,<style>p{margin:0}</style><p>two</p>',
	]
	const { options, stdout, logs } = setup()
	expect(await urls_command(urls, options)).toBe(0)
	const results = JSON.parse(stdout.join(''))
	expect(results.map((result: { url: string }) => result.url)).toEqual(urls)
	for (const result of results) {
		expect(result.coverage.total_stylesheets).toBe(1)
		expect(result.analysis).toHaveProperty('colors')
	}
	expect(logs).toEqual([])
})

test('leaves out urls that disallow us and says so on stderr', { timeout: 20_000 }, async () => {
	const server = await start_server(
		new Hono().all('*', (c) => c.text('User-agent: *\nDisallow: /')),
	)
	try {
		const allowed = 'data:text/html,<style>a{color:red}</style><a>one</a>'
		const { options, stdout, logs } = setup()
		await urls_command([`${server.origin}/`, allowed], options)
		expect(JSON.parse(stdout.join('')).map((result: { url: string }) => result.url)).toEqual([
			allowed,
		])
		expect(logs).toEqual([`skipped ${server.origin}/ (robots.txt)`])
	} finally {
		await server.close()
	}
})

test('keeps going after a url that fails, and reports it', { timeout: 30_000 }, async () => {
	const server = await start_server(new Hono())
	await server.close()
	const ok = 'data:text/html,<style>a{color:red}</style><a>one</a>'
	const { options, stdout, logs } = setup()
	expect(await urls_command([`${server.origin}/`, ok], options)).toBe(1)
	expect(JSON.parse(stdout.join(''))).toHaveLength(1)
	expect(logs[0]).toMatch(/^failed http:\/\/127\.0\.0\.1:\d+\/ \(/)
})

test('with --out, writes a folder per site and prints nothing', { timeout: 30_000 }, async () => {
	const out = await mkdtemp(join(tmpdir(), 'urls-'))
	const server = await start_server(
		new Hono()
			.get('/', (c) => c.html('<style>a{color:red}</style><a>x</a>'))
			.get('/other', (c) => c.html('<a>y</a>')),
	)
	try {
		const { options, stdout, logs } = setup({ out })
		const failed = await urls_command(
			[`${server.origin}/`, `${server.origin}/other`, 'data:text/html,<a>x</a>'],
			options,
		)
		expect(failed).toBe(1)
		expect(stdout).toEqual([])
		expect(await readdir(join(out, 'sites'))).toHaveLength(1)
		expect(logs).toEqual([
			expect.stringContaining('another URL of'),
			expect.stringContaining('not an http(s) URL'),
		])
	} finally {
		await server.close()
		await rm(out, { recursive: true, force: true })
	}
})
