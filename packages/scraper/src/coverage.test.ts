import { expect, test } from 'vitest'
import { summarize_coverage } from './coverage.ts'

const partial = 'a{color:red}\n.b{color:blue}'
const full = 'p{margin:0}'

test('summarizes line coverage per stylesheet and in total', () => {
	const summary = summarize_coverage([
		{ url: 'https://site.test/one.css', text: partial, ranges: [{ start: 0, end: 12 }] },
		{ url: 'https://site.test/two.css', text: full, ranges: [{ start: 0, end: full.length }] },
	])
	expect(summary).toEqual({
		total_stylesheets: 2,
		total_lines: 10,
		covered_lines: 7,
		uncovered_lines: 3,
		line_coverage_ratio: 0.7,
		stylesheets: [
			{
				url: 'https://site.test/one.css',
				total_lines: 7,
				covered_lines: 4,
				uncovered_lines: 3,
				line_coverage_ratio: 4 / 7,
			},
			{
				url: 'https://site.test/two.css',
				total_lines: 3,
				covered_lines: 3,
				uncovered_lines: 0,
				line_coverage_ratio: 1,
			},
		],
	})
})

test('does not expose css text, chunks or bytes', () => {
	const summary = summarize_coverage([
		{ url: 'https://site.test/one.css', text: full, ranges: [{ start: 0, end: full.length }] },
	])
	const text = JSON.stringify(summary)
	expect(text).not.toContain('chunks')
	expect(text).not.toContain('bytes')
	expect(text).not.toContain('margin')
})
