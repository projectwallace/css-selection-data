import { expect, test } from 'vitest'
import { summarize_analysis } from './analysis.ts'

const css =
	'a { COLOR: RED; margin: 1PX }\nb { color: #FFF }\n@media (min-width: 10px) { c { color: red } }'

test('lowercases values with the analyzer normalize option', () => {
	const { colors } = summarize_analysis(css) as any
	expect(colors.unique).toEqual({ red: 2, '#fff': 1 })
	expect(colors.total).toBe(3)
	expect(colors.total_unique).toBe(2)
	expect(colors.by_context.color.total).toBe(3)
})

test('summarizes numeric counts', () => {
	const { rules } = summarize_analysis(css) as any
	expect(rules.nesting.unique).toEqual({ '0': 2, '1': 1 })
	expect(rules.nesting.summary).toMatchObject({ total: 3, min: 0, max: 1, sum: 1 })
})

test('is plain JSON without locations or sequences', () => {
	const analysis = summarize_analysis(css)
	expect(JSON.parse(JSON.stringify(analysis))).toEqual(analysis)
	const text = JSON.stringify(analysis)
	expect(text).not.toContain('"locations"')
	expect(text).not.toContain('"sequence"')
})
