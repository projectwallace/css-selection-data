import { expect, test } from 'vitest'
import { create_tracker } from './tracker.ts'

test('lists the sites that are running, longest first, until they end', () => {
	let time = 0
	const tracker = create_tracker(() => time)
	tracker.start('https://a.test')
	time = 1000
	tracker.start('https://b.test')
	time = 3000
	expect(tracker.active()).toEqual([
		{ origin: 'https://a.test', elapsed_ms: 3000 },
		{ origin: 'https://b.test', elapsed_ms: 2000 },
	])
	tracker.end('https://a.test')
	expect(tracker.active().map((site) => site.origin)).toEqual(['https://b.test'])
	expect(tracker.elapsed_ms()).toBe(3000)
})

test('has no rate in the first seconds', () => {
	let time = 0
	const tracker = create_tracker(() => time)
	tracker.finish()
	time = 4000
	expect(tracker.rate()).toBeUndefined()
})

test('measures sites per second over the last minute', () => {
	let time = 0
	const tracker = create_tracker(() => time)
	for (let i = 0; i < 20; i++) {
		time += 1000
		tracker.finish()
	}
	// 20 sites in 20 seconds
	expect(tracker.rate()).toBe(1)
	// Nothing finished for a long time: the old sites fall out of the window
	time += 120_000
	expect(tracker.rate()).toBe(0)
})
