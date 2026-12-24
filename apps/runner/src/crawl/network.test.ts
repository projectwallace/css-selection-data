import { Hono } from 'hono'
import { expect, test } from 'vitest'
import { start_server } from '../test-server.ts'
import { network_ok } from './network.ts'

test('the network is up when any probe answers, whatever the status', async () => {
	const up = await start_server(new Hono().get('/', (c) => c.text('down for maintenance', 503)))
	const dead = await start_server(new Hono())
	await dead.close()
	try {
		expect(await network_ok([up.origin])).toBe(true)
		expect(await network_ok([dead.origin, up.origin])).toBe(true)
	} finally {
		await up.close()
	}
})

test('the network is down when no probe answers in time', async () => {
	const dead = await start_server(new Hono())
	await dead.close()
	const hanging = await start_server(new Hono().all('/', () => new Promise<Response>(() => {})))
	try {
		expect(await network_ok([dead.origin])).toBe(false)
		expect(await network_ok([dead.origin, hanging.origin], 50)).toBe(false)
	} finally {
		await hanging.close()
	}
})
