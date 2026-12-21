import { expect, test } from 'vitest'
import { summarize_analysis } from './analysis.ts'
import { summarize_coverage } from './coverage.ts'
import { run_analysis } from './run-analysis.ts'

const css = 'a { color: red }\n.b { color: blue }\n'
const coverage = [{ url: 'https://site.test/a.css', text: css, ranges: [{ start: 0, end: 16 }] }]

test('returns the same as analyzing on the main thread', async () => {
	expect(await run_analysis({ css, coverage })).toEqual({
		analysis: summarize_analysis(css),
		coverage: summarize_coverage(coverage),
	})
})

test('rejects when the analysis throws', async () => {
	await expect(run_analysis({ css: undefined as never, coverage })).rejects.toThrow(
		/undefined/,
	)
})

test('does not start when already aborted', async () => {
	const signal = AbortSignal.abort(new Error('too late'))
	await expect(run_analysis({ css, coverage }, signal)).rejects.toThrow('too late')
})

test('aborting stops an analysis that is busy, without blocking timers', async () => {
	// Takes far longer than the test does
	const endless = Array.from({ length: 400_000 }, (_, i) => `.a${i} > b { color: #${i} }`).join(
		'\n',
	)
	const controller = new AbortController()
	const started = performance.now()
	setTimeout(() => controller.abort(new Error('timed out')), 500)
	await expect(run_analysis({ css: endless, coverage }, controller.signal)).rejects.toThrow(
		'timed out',
	)
	expect(performance.now() - started).toBeLessThan(1_500)
})
