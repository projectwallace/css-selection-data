import { with_retry } from '../state/db.ts'
import type { SiteQueue } from '../state/queue.ts'
import type { SiteStore } from '../store/site-store.ts'
import { StoreUnavailableError } from '../store/store-error.ts'
import type { Outcome, Site, SiteMeta } from '../types.ts'
import type { DiskGuard } from './disk-guard.ts'
import { InfraError } from './infra-error.ts'
import { error_message, failed_outcome } from './outcomes.ts'

type StopReason = 'drained' | 'limit' | 'disk' | 'store' | 'aborted' | 'infra'

export type PoolResult = {
	processed: number
	reason: StopReason
	// Set when the reason is `infra` or `store`
	message?: string
}

export type PoolOptions = {
	queue: SiteQueue
	store: SiteStore
	run_site: (site: Site) => Promise<Outcome>
	disk: DiskGuard
	concurrency: number
	signal: AbortSignal
	// Stop after this many sites
	limit?: number
	// How long in-flight sites get to finish after an abort
	grace_ms?: number
	log?: (message: string) => void
	// A worker starts on a site, and is done with it (whatever happened: finished, given back or lost)
	on_start?: (site: Site) => void
	on_end?: (site: Site) => void
	on_done?: (meta: SiteMeta) => void
	// Nothing finished for `stall_ms` while sites are running: something is stuck
	on_stall?: () => Promise<void> | void
	stall_ms?: number
	// After this many failures in a row (probably our network is down) workers back off instead of burning attempts
	cooldown_after?: number
	// Asked after `cooldown_after` failures in a row: when the network is fine, a run of bad sites (slow government
	// portals that sort together, say) is no reason to wait. Without it the workers always back off.
	network_ok?: () => Promise<boolean>
	cooldown_max_ms?: number
	sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const MAX_INFRA_ERRORS = 3
const MAX_CLAIM_ERRORS = 30

function default_sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms)
		function done() {
			clearTimeout(timer)
			signal.removeEventListener('abort', done)
			resolve()
		}
		signal.addEventListener('abort', done, { once: true })
	})
}

function is_disk_full(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC'
}

// Runs `concurrency` workers that each loop claim → scrape → write folder → record. A problem with one site, one
// write or one DB call is handled in the worker and never ends the crawl; only things that make progress impossible
// (no browser, no DB, full disk, unreachable store) stop it, and they stop it cleanly.
export async function run_pool(options: PoolOptions): Promise<PoolResult> {
	const { queue, store, disk, signal, limit } = options
	const log = options.log ?? (() => {})
	const sleep = options.sleep ?? default_sleep
	const grace_ms = options.grace_ms ?? 30_000
	const cooldown_after = options.cooldown_after ?? 50
	const cooldown_max_ms = options.cooldown_max_ms ?? 5 * 60_000

	const in_flight = new Set<string>()
	let started = 0
	let processed = 0
	let infra_errors = 0
	let claim_errors = 0
	let consecutive_failures = 0
	let last_finish = Date.now()
	let stop: PoolResult | undefined

	function stop_with(reason: StopReason, message?: string) {
		stop ??= message === undefined ? { processed, reason } : { processed, reason, message }
	}
	function stopped() {
		return stop !== undefined || signal.aborted
	}

	// Workers that hit the streak together share one probe
	let probing: Promise<boolean> | undefined
	function network_up(): Promise<boolean> {
		if (!options.network_ok) {
			return Promise.resolve(false)
		}
		probing ??= options
			.network_ok()
			.catch(() => false)
			.finally(() => {
				probing = undefined
			})
		return probing
	}

	async function process_site(site: Site) {
		in_flight.add(site.origin)
		options.on_start?.(site)
		try {
			let outcome: Outcome
			try {
				outcome = await options.run_site(site)
				infra_errors = 0
			} catch (error) {
				if (error instanceof InfraError) {
					// Not the site's fault: give it back with its attempt, and give the browser a moment
					queue.release(site.origin, { refund: true })
					infra_errors++
					log(`infrastructure error (${infra_errors}/${MAX_INFRA_ERRORS}): ${error_message(error)}`)
					if (infra_errors >= MAX_INFRA_ERRORS) {
						stop_with('infra', error_message(error))
					} else {
						await sleep(2_000 * infra_errors, signal)
					}
					return
				}
				outcome = failed_outcome(site, error)
			}

			try {
				outcome = { ...outcome, meta: await store.write(outcome) }
			} catch (error) {
				if (is_disk_full(error)) {
					queue.release(site.origin, { refund: true })
					log('disk is full, stopping')
					stop_with('disk')
					return
				}
				if (error instanceof StoreUnavailableError) {
					// Not the site's fault: give it back with its attempt instead of failing every site after it
					queue.release(site.origin, { refund: true })
					log(`${error_message(error)}, stopping`)
					stop_with('store', error_message(error))
					return
				}
				log(`could not write ${site.origin}: ${error_message(error)}`)
				// Failed sites are not stored: the row below records the failure
				outcome = failed_outcome(
					site,
					new Error(`could not write results: ${error_message(error)}`),
				)
			}

			try {
				await with_retry(() => queue.record(outcome.meta))
			} catch (error) {
				// A finished folder is healed by reconcile on the next start; an expired claim is picked up again
				log(`could not record ${site.origin}: ${error_message(error)}`)
			}
			processed++
			last_finish = Date.now()
			options.on_done?.(outcome.meta)

			if (outcome.meta.status === 'failed') {
				consecutive_failures++
				if (consecutive_failures >= cooldown_after && (await network_up())) {
					// Another worker that shared the probe may have said so already
					if (consecutive_failures >= cooldown_after) {
						log(`${consecutive_failures} failures in a row, but the network is up: going on`)
						consecutive_failures = 0
					}
				} else if (consecutive_failures >= cooldown_after) {
					const delay = Math.min(
						cooldown_max_ms,
						1_000 * 2 ** Math.min(consecutive_failures - cooldown_after, 20),
					)
					log(
						`${consecutive_failures} failures in a row and the network seems down, waiting ${Math.round(delay / 1000)}s`,
					)
					await sleep(delay, signal)
				}
			} else {
				consecutive_failures = 0
			}
		} finally {
			in_flight.delete(site.origin)
			options.on_end?.(site)
		}
	}

	async function worker() {
		while (!stopped()) {
			if (!(await disk.ok())) {
				log('free disk space is below the floor, stopping')
				stop_with('disk')
				return
			}
			if (stopped()) {
				return
			}
			if (limit !== undefined && started >= limit) {
				stop_with('limit')
				return
			}
			// Reserve before claiming, so concurrent workers never overshoot the limit
			started++
			let site: Site | undefined
			try {
				site = await with_retry(() => queue.claim())
				claim_errors = 0
			} catch (error) {
				started--
				claim_errors++
				log(`could not claim a site (${claim_errors}/${MAX_CLAIM_ERRORS}): ${error_message(error)}`)
				if (claim_errors >= MAX_CLAIM_ERRORS) {
					stop_with('infra', `the database keeps failing: ${error_message(error)}`)
					return
				}
				await sleep(2_000, signal)
				continue
			}
			if (!site) {
				started--
				return
			}
			try {
				await process_site(site)
			} catch (error) {
				// Defensive: process_site handles its own errors, but a worker must never die
				log(`unexpected error for ${site.origin}: ${error_message(error)}`)
			}
		}
	}

	const stall_ms = options.stall_ms ?? 10 * 60_000
	const stall_timer = options.on_stall
		? setInterval(
				() => {
					if (in_flight.size > 0 && Date.now() - last_finish > stall_ms) {
						last_finish = Date.now()
						log(`nothing finished for ${Math.round(stall_ms / 1000)}s, restarting the browser`)
						Promise.resolve(options.on_stall?.()).catch((error) =>
							log(`restart failed: ${error_message(error)}`),
						)
					}
				},
				Math.max(10, Math.min(60_000, stall_ms / 4)),
			)
		: undefined

	let grace_timer: NodeJS.Timeout | undefined
	const grace = new Promise<'grace'>((resolve) => {
		signal.addEventListener(
			'abort',
			() => {
				grace_timer = setTimeout(() => resolve('grace'), grace_ms)
			},
			{ once: true },
		)
	})
	try {
		const workers = Promise.all(Array.from({ length: options.concurrency }, () => worker()))
		const first = await Promise.race([workers.then(() => 'done' as const), grace])
		if (first === 'grace') {
			// Out of patience: hand the unfinished sites back so the next run starts them right away
			for (const origin of in_flight) {
				queue.release(origin, { refund: true })
			}
			log(`gave up on ${in_flight.size} sites that did not finish in time`)
		}
		if (stop) {
			return { ...stop, processed }
		}
		return { processed, reason: signal.aborted ? 'aborted' : 'drained' }
	} finally {
		clearInterval(stall_timer)
		clearTimeout(grace_timer)
	}
}
