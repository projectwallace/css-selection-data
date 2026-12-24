import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { open_db, type Db } from '../state/db.ts'
import { create_queue, type SiteQueue } from '../state/queue.ts'
import { create_site_store, type SiteStore } from '../store/site-store.ts'
import { StoreUnavailableError } from '../store/store-error.ts'
import type { Outcome, Site, SiteMeta } from '../types.ts'
import { sleep } from '../sleep.ts'
import { InfraError } from './infra-error.ts'
import { base_meta, failed_outcome } from './outcomes.ts'
import { run_pool, type PoolOptions } from './pool.ts'

let dir: string
let db: Db
let queue: SiteQueue
let store: SiteStore
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'pool-'))
	db = open_db(join(dir, 'state.sqlite'))
	queue = create_queue(db, { lease_ms: 60_000, retry_before: Date.now() })
	store = create_site_store(dir)
})
afterEach(async () => {
	db.close()
	await rm(dir, { recursive: true, force: true })
})

function seed(count: number) {
	queue.upsert(
		Array.from({ length: count }, (_, i) => ({ origin: `https://site${i}.test`, rank: i + 1 })),
	)
}

function success(site: Site): Outcome {
	return { meta: { ...base_meta(site, 0, 10), status: 'success', http_status: 200 } }
}

async function no_sleep() {}
const disk_ok = { ok: async () => true }

// Fault injection, kept out of the tests so that tests stay free of conditionals
function throws_for_rank(rank: number, error: Error): PoolOptions['run_site'] {
	return async (site) => {
		if (site.rank === rank) {
			throw error
		}
		return success(site)
	}
}

function failing_outcome_below(rank: number): PoolOptions['run_site'] {
	return async (site) =>
		site.rank <= rank ? failed_outcome(site, new Error('dns')) : success(site)
}

function throws_once(error: Error): PoolOptions['run_site'] {
	let first = true
	return async (site) => {
		if (first) {
			first = false
			throw error
		}
		return success(site)
	}
}

function aborts_at_rank(controller: AbortController, rank: number): PoolOptions['run_site'] {
	return async (site) => {
		if (site.rank === rank) {
			controller.abort()
		}
		await sleep(5)
		return success(site)
	}
}

function store_failing_on_success(real: SiteStore, rank: number, error: Error): SiteStore {
	return {
		...real,
		async write(outcome) {
			if (outcome.meta.rank === rank && outcome.meta.status === 'success') {
				throw error
			}
			return real.write(outcome)
		},
	}
}

function queue_failing_to_record(real: SiteQueue, rank: number): SiteQueue {
	return {
		...real,
		record(meta: SiteMeta) {
			if (meta.rank === rank) {
				throw new Error('disk I/O error')
			}
			real.record(meta)
		},
	}
}

function disk_ok_for(checks: number) {
	let used = 0
	return { ok: async () => ++used <= checks }
}

function options(overrides: Partial<PoolOptions> = {}): PoolOptions {
	return {
		queue,
		store,
		run_site: async (site) => success(site),
		disk: disk_ok,
		concurrency: 3,
		signal: new AbortController().signal,
		sleep: no_sleep,
		...overrides,
	}
}

async function sites_on_disk() {
	return (await readdir(join(dir, 'sites'))).toSorted()
}

test('scrapes every site once, in parallel, and writes folder and row for each', async () => {
	seed(10)
	let running = 0
	let max_running = 0
	const result = await run_pool(
		options({
			run_site: async (site) => {
				max_running = Math.max(max_running, ++running)
				await sleep(5)
				running--
				return success(site)
			},
		}),
	)
	expect(result).toEqual({ processed: 10, reason: 'drained' })
	expect(max_running).toBe(3)
	expect(queue.stats()).toMatchObject({ success: 10, pending: 0, claimed: 0 })
	expect(await sites_on_disk()).toHaveLength(10)
})

test('a site that throws is recorded as failed and the crawl goes on', async () => {
	seed(5)
	const result = await run_pool(
		options({ run_site: throws_for_rank(2, new Error('boom\nstack line')) }),
	)
	expect(result.processed).toBe(5)
	expect(queue.stats()).toMatchObject({ success: 4, failed: 1 })
	expect(db.prepare("SELECT error FROM sites WHERE status = 'failed'").get()).toEqual({
		error: 'boom',
	})
})

test('a failing folder write turns that site into a failure only', async () => {
	seed(3)
	const flaky = store_failing_on_success(store, 2, new Error('EACCES: nope'))
	const result = await run_pool(options({ store: flaky }))
	expect(result.processed).toBe(3)
	expect(queue.stats()).toMatchObject({ success: 2, failed: 1 })
	// The failed site is not stored: its row says what went wrong
	expect(await sites_on_disk()).toHaveLength(2)
})

test('a failing DB record does not stop the crawl, and reconcile can heal it later', async () => {
	seed(3)
	const flaky = queue_failing_to_record(queue, 2)
	const result = await run_pool(options({ queue: flaky }))
	expect(result.processed).toBe(3)
	expect(queue.stats()).toMatchObject({ success: 2, claimed: 1 })
	expect(await sites_on_disk()).toHaveLength(3)
})

test('a full disk stops the crawl cleanly and gives the site back with its attempt', async () => {
	seed(5)
	const full = store_failing_on_success(
		store,
		3,
		Object.assign(new Error('no space'), { code: 'ENOSPC' }),
	)
	const result = await run_pool(options({ store: full, concurrency: 1 }))
	expect(result.reason).toBe('disk')
	expect(queue.stats()).toMatchObject({ success: 2, pending: 3, claimed: 0 })
	expect(db.prepare('SELECT attempts FROM sites WHERE rank = 3').get()).toEqual({ attempts: 0 })
})

test('an unreachable store stops the crawl and gives the site back, instead of failing every site', async () => {
	seed(5)
	const down = store_failing_on_success(
		store,
		3,
		new StoreUnavailableError('R2 PUT sites/site2.test.tar.gz failed: 503'),
	)
	const result = await run_pool(options({ store: down, concurrency: 1 }))
	expect(result).toEqual({
		processed: 2,
		reason: 'store',
		message: 'R2 PUT sites/site2.test.tar.gz failed: 503',
	})
	expect(queue.stats()).toMatchObject({ success: 2, failed: 0, pending: 3, claimed: 0 })
	expect(db.prepare('SELECT attempts FROM sites WHERE rank = 3').get()).toEqual({ attempts: 0 })
})

test('stops claiming when the disk guard says the floor is reached', async () => {
	seed(10)
	const result = await run_pool(options({ concurrency: 1, disk: disk_ok_for(4) }))
	expect(result).toEqual({ processed: 4, reason: 'disk' })
	expect(queue.stats()).toMatchObject({ success: 4, pending: 6 })
})

test('stops after the limit without overshooting with many workers', async () => {
	seed(20)
	const result = await run_pool(options({ limit: 7, concurrency: 5 }))
	expect(result).toEqual({ processed: 7, reason: 'limit' })
	expect(queue.stats()).toMatchObject({ success: 7, pending: 13 })
})

test('a broken browser gives sites back without using their attempt, then stops the crawl', async () => {
	seed(5)
	const result = await run_pool(
		options({
			concurrency: 1,
			run_site: async () => {
				throw new InfraError('no browser')
			},
		}),
	)
	expect(result).toEqual({ processed: 0, reason: 'infra', message: 'no browser' })
	expect(queue.stats()).toMatchObject({ pending: 5, failed: 0 })
	expect(db.prepare('SELECT MAX(attempts) AS attempts FROM sites').get()).toEqual({ attempts: 0 })
})

test('a transient infrastructure error does not stop the crawl', async () => {
	seed(4)
	const result = await run_pool(
		options({ concurrency: 1, run_site: throws_once(new InfraError('browser crashed')) }),
	)
	expect(result).toEqual({ processed: 4, reason: 'drained' })
})

test('an abort lets running sites finish, claims nothing new, and leaves the rest pending', async () => {
	seed(10)
	const controller = new AbortController()
	const result = await run_pool(
		options({
			signal: controller.signal,
			concurrency: 2,
			run_site: aborts_at_rank(controller, 3),
		}),
	)
	expect(result.reason).toBe('aborted')
	const stats = queue.stats()
	expect(stats.claimed).toBe(0)
	expect(stats.success).toBeGreaterThanOrEqual(3)
	expect(stats.success + stats.pending).toBe(10)
	expect(stats.pending).toBeGreaterThan(0)
})

test('after the grace period, sites that are still running are handed back', async () => {
	seed(3)
	const controller = new AbortController()
	const result = await run_pool(
		options({
			signal: controller.signal,
			concurrency: 1,
			grace_ms: 20,
			run_site: async () => {
				controller.abort()
				// Hangs forever
				return new Promise<Outcome>(() => {})
			},
		}),
	)
	expect(result.reason).toBe('aborted')
	expect(queue.stats()).toMatchObject({ pending: 3, claimed: 0 })
	expect(db.prepare('SELECT MAX(attempts) AS attempts FROM sites').get()).toEqual({ attempts: 0 })
})

test('backs off after many failures in a row while the network is down, and recovers on the first success', async () => {
	seed(6)
	const sleeps: number[] = []
	let probes = 0
	await run_pool(
		options({
			concurrency: 1,
			cooldown_after: 2,
			cooldown_max_ms: 4_000,
			network_ok: async () => {
				probes++
				return false
			},
			sleep: async (ms) => {
				sleeps.push(ms)
			},
			run_site: failing_outcome_below(4),
		}),
	)
	expect(sleeps).toEqual([1_000, 2_000, 4_000])
	expect(probes).toBe(3)
})

test('does not wait when the sites fail but the network is up', async () => {
	seed(6)
	const sleeps: number[] = []
	const logs: string[] = []
	await run_pool(
		options({
			concurrency: 1,
			cooldown_after: 2,
			network_ok: async () => true,
			sleep: async (ms) => {
				sleeps.push(ms)
			},
			log: (message) => logs.push(message),
			run_site: failing_outcome_below(6),
		}),
	)
	expect(sleeps).toEqual([])
	expect(logs).toEqual([
		'2 failures in a row, but the network is up: going on',
		'2 failures in a row, but the network is up: going on',
		'2 failures in a row, but the network is up: going on',
	])
	expect(queue.stats()).toMatchObject({ failed: 6 })
})

test('workers that hit the streak together share one probe', async () => {
	seed(8)
	let probes = 0
	await run_pool(
		options({
			concurrency: 4,
			cooldown_after: 4,
			network_ok: async () => {
				probes++
				await sleep(20)
				return true
			},
			run_site: async (site) => {
				await sleep(5)
				return failed_outcome(site, new Error('timeout'))
			},
		}),
	)
	expect(probes).toBeLessThan(8)
})

test('restarts the browser when nothing finishes for too long', async () => {
	seed(1)
	let stalls = 0
	await run_pool(
		options({
			concurrency: 1,
			stall_ms: 40,
			on_stall: () => {
				stalls++
			},
			run_site: async (site) => {
				await sleep(150)
				return success(site)
			},
		}),
	)
	expect(stalls).toBeGreaterThan(0)
})

test('a claim that keeps failing stops the crawl instead of spinning forever', async () => {
	seed(1)
	const broken: SiteQueue = {
		...queue,
		claim() {
			throw new Error('database disk image is malformed')
		},
	}
	const result = await run_pool(options({ queue: broken, concurrency: 1 }))
	expect(result.reason).toBe('infra')
	expect(result.message).toMatch(/malformed/)
})

test('tells when a worker starts and ends with a site, also when the site is given back', async () => {
	seed(4)
	const events: string[] = []
	await run_pool(
		options({
			concurrency: 1,
			run_site: throws_for_rank(2, new InfraError('no browser')),
			on_start: (site) => events.push(`start ${site.rank}`),
			on_end: (site) => events.push(`end ${site.rank}`),
		}),
	)
	expect(events.slice(0, 6)).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 2', 'end 2'])
	expect(events.filter((event) => event.startsWith('start'))).toHaveLength(
		events.filter((event) => event.startsWith('end')).length,
	)
})

test('records the size of the files of a site', async () => {
	seed(1)
	await run_pool(
		options({
			run_site: async (site) => ({
				...success(site),
				files: {
					sources: [{ type: 'style', url: site.origin, css: 'a{color:red}' }],
					result_json: '{}',
				},
			}),
		}),
	)
	expect(queue.stats().disk_bytes).toBeGreaterThan(12)
})
