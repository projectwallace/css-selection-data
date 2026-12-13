import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { run } from './run.ts'

test('scrapes every url', { timeout: 15_000 }, async () => {
	const urls = [
		'data:text/html,<style>a{color:red}</style><a>one</a>',
		'data:text/html,<style>p{margin:0}</style><p>two</p>',
	]
	const results = await run(urls)
	expect(results.map((result) => result.url)).toEqual(urls)
	for (const result of results) {
		expect(result.coverage.total_stylesheets).toBe(1)
		expect(result.analysis).toHaveProperty('colors')
	}
})

test('leaves out urls that disallow us', { timeout: 15_000 }, async () => {
	// Every path answers with a robots.txt that disallows everything
	const app = new Hono().all('*', (c) => c.text('User-agent: *\nDisallow: /'))
	const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server
	await once(server, 'listening')
	const { port } = server.address() as AddressInfo
	try {
		const allowed = 'data:text/html,<style>a{color:red}</style><a>one</a>'
		const results = await run([`http://127.0.0.1:${port}/`, allowed])
		expect(results.map((result) => result.url)).toEqual([allowed])
	} finally {
		server.closeAllConnections()
		server.close()
	}
})
