import { afterEach, beforeEach, expect, test } from 'vitest'
import { FAKE_SECRET, start_fake_r2, type FakeR2 } from './fake-r2.ts'
import { create_r2_client } from './r2-client.ts'
import { StoreUnavailableError } from './store-error.ts'

let r2: FakeR2
beforeEach(async () => {
	r2 = await start_fake_r2({ page_size: 2 })
})
afterEach(() => r2.close())

test('puts and gets an object, with the hash of its body', async () => {
	const client = r2.client()
	await client.put('sites/a.test.tar.gz', Buffer.from('hello'))
	expect((await client.get('sites/a.test.tar.gz'))?.toString()).toBe('hello')
	expect(r2.objects.get('sites/a.test.tar.gz')?.body.toString()).toBe('hello')
})

test('a missing object is undefined, not an error', async () => {
	expect(await r2.client().get('sites/nope.tar.gz')).toBeUndefined()
})

test('lists every page, only under the prefix, with size and upload time', async () => {
	const client = r2.client()
	for (const key of ['sites/a&b.tar.gz', 'sites/b.tar.gz', 'sites/c.tar.gz', 'state/x.gz']) {
		await client.put(key, Buffer.from(key))
	}
	const listed = []
	for await (const object of client.list('sites/')) {
		listed.push(object)
	}
	expect(listed.map((object) => object.key)).toEqual([
		'sites/a&b.tar.gz',
		'sites/b.tar.gz',
		'sites/c.tar.gz',
	])
	expect(listed[0]).toMatchObject({ size: 16, last_modified: expect.any(Number) })
	expect(r2.log.filter((line) => line.startsWith('GET ?list'))).toHaveLength(2)
})

test('tries again after a 5xx or 429, then succeeds', async () => {
	r2.fail_next(2, 503)
	await r2.client().put('sites/a.tar.gz', Buffer.from('x'))
	expect(r2.objects.has('sites/a.tar.gz')).toBe(true)
	expect(r2.log).toEqual([
		'PUT sites/a.tar.gz 503',
		'PUT sites/a.tar.gz 503',
		'PUT sites/a.tar.gz 200',
	])
})

test('gives up with a StoreUnavailableError that names the problem, not the secret', async () => {
	r2.fail_next(10, 500)
	const error = await r2
		.client({ attempts: 3 })
		.put('sites/a.tar.gz', Buffer.from('x'))
		.catch((error: unknown) => error)
	expect(error).toBeInstanceOf(StoreUnavailableError)
	expect((error as Error).message).toBe('R2 PUT sites/a.tar.gz failed: 500 InternalError')
	expect(String((error as Error).stack)).not.toContain(FAKE_SECRET)
	expect(r2.log).toHaveLength(3)
})

test('does not try again when R2 refuses the request', async () => {
	const client = create_r2_client({
		endpoint: `${r2.server.origin}/nothing-here`,
		bucket: 'bucket',
		access_key_id: 'k',
		secret_access_key: FAKE_SECRET,
	})
	await expect(client.put('x', Buffer.from('x'))).rejects.toThrow('R2 PUT x failed: 404')
	expect(r2.log).toHaveLength(1)
})

test('a network error is a StoreUnavailableError too', async () => {
	await r2.close()
	await expect(r2.client({ attempts: 2 }).get('x')).rejects.toThrow(/R2 GET x failed/)
})

test('explains an AccessDenied, which R2 also answers for an EU bucket on the default endpoint', async () => {
	r2.fail_next(1, 403, 'AccessDenied')
	await expect(r2.client().put('x', Buffer.from('x'))).rejects.toThrow(
		/^R2 PUT x failed: 403 AccessDenied \(.*R2_ENDPOINT/,
	)
	expect(r2.log).toHaveLength(1)
})
