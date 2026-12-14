import { expect, test } from 'vitest'
import { create_disk_guard } from './disk-guard.ts'

test('is ok while free space is above the floor, and caches the lookup', async () => {
	let free = 100
	let lookups = 0
	let time = 0
	const guard = create_disk_guard({
		path: '/',
		min_free_bytes: 50,
		now: () => time,
		ttl_ms: 1000,
		statfs_fn: async () => {
			lookups++
			return { bavail: free, bsize: 1 }
		},
	})
	expect(await guard.ok()).toBe(true)
	free = 10
	expect(await guard.ok()).toBe(true)
	expect(lookups).toBe(1)
	time = 1000
	expect(await guard.ok()).toBe(false)
})

test('does not stop the crawl when free space cannot be looked up', async () => {
	const guard = create_disk_guard({
		path: '/',
		min_free_bytes: 50,
		statfs_fn: async () => {
			throw new Error('unsupported')
		},
	})
	expect(await guard.ok()).toBe(true)
})

test('works with the real file system', async () => {
	expect(await create_disk_guard({ path: '.', min_free_bytes: 1 }).ok()).toBe(true)
	expect(await create_disk_guard({ path: '.', min_free_bytes: Number.MAX_SAFE_INTEGER }).ok()).toBe(
		false,
	)
})
