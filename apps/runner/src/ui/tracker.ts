const RATE_WINDOW_MS = 60_000
// Below this a rate says nothing yet
const MIN_RATE_WINDOW_MS = 5_000

export type ActiveSite = { origin: string; elapsed_ms: number }

// What this run is doing right now: which sites are being scraped and how fast sites get finished.
// Everything that outlives a run (counts, sizes) comes from the database instead.
export function create_tracker(now: () => number = Date.now) {
	const started_at = now()
	const active = new Map<string, number>()
	let finished: number[] = []

	return {
		start(origin: string) {
			active.set(origin, now())
		},
		end(origin: string) {
			active.delete(origin)
		},
		// A site is finished for good (success, skipped or failed)
		finish() {
			finished.push(now())
		},
		active(): ActiveSite[] {
			const at = now()
			return [...active]
				.map(([origin, since]) => ({ origin, elapsed_ms: at - since }))
				.toSorted((a, b) => b.elapsed_ms - a.elapsed_ms)
		},
		// Sites finished per second over the last minute, or undefined in the first seconds of a run
		rate(): number | undefined {
			const at = now()
			finished = finished.filter((time) => at - time <= RATE_WINDOW_MS)
			const window = Math.min(RATE_WINDOW_MS, at - started_at)
			if (window < MIN_RATE_WINDOW_MS) {
				return undefined
			}
			return finished.length / (window / 1000)
		},
		elapsed_ms: () => now() - started_at,
	}
}

export type Tracker = ReturnType<typeof create_tracker>
