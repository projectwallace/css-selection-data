import { expect, test } from 'vitest'
import { summarize_analysis } from './analysis.ts'

const css =
	'a { COLOR: RED; margin: 1PX }\nb { color: #FFF }\n@media (min-width: 10px) { c { color: red } }'

test('lowercases values with the analyzer normalize option', () => {
	const { colors } = summarize_analysis(css) as any
	expect(colors.unique).toEqual({ red: { count: 2 }, '#fff': { count: 1 } })
	expect(colors.total).toBe(3)
	expect(colors.total_unique).toBe(2)
	expect(colors.by_context.color.total).toBe(3)
})

test('summarizes numeric counts', () => {
	const { rules } = summarize_analysis(css) as any
	expect(rules.nesting.unique).toEqual({ '0': { count: 2 }, '1': { count: 1 } })
	expect(rules.nesting.summary).toMatchObject({ total: 3, min: 0, max: 1, sum: 1 })
})

test('adds uniqueness ratio to counts', () => {
	const { colors } = summarize_analysis(css) as any
	expect(colors.uniqueness_ratio).toBeCloseTo(2 / 3)
})

test('is plain JSON without locations or sequences', () => {
	const analysis = summarize_analysis(css)
	expect(JSON.parse(JSON.stringify(analysis))).toEqual(analysis)
	const text = JSON.stringify(analysis)
	expect(text).not.toContain('"locations"')
	expect(text).not.toContain('"sequence"')
})

const rich_css = `@import url(a.css) layer(base);
@layer base, theme;
@font-face { font-family: X; src: url(x.woff2) }
@keyframes spin { from { opacity: 0 } }
@media (min-width: 10px) { a:hover, #id::before { color: red; animation: spin 1s } }
@supports (display: grid) { [role="button"] { display: grid } }
.x { background: url(data:image/png;base64,AAA) }`

test('keeps nested selector results', () => {
	const { selectors } = summarize_analysis(rich_css) as any
	expect(selectors.total).toBe(4)
	expect(selectors.unique['a:hover']).toEqual({ count: 1 })
	expect(selectors.complexity.total).toBe(4)
	expect(selectors.pseudo_classes.unique).toEqual({ hover: { count: 1 } })
	expect(selectors.pseudo_elements.unique).toEqual({ before: { count: 1 } })
	expect(selectors.ids.total).toBe(1)
	expect(selectors.accessibility.total).toBe(1)
	expect(selectors.keyframes.total).toBe(1)
})

test('keeps nested at-rule results', () => {
	const { atrules } = summarize_analysis(rich_css) as any
	expect(atrules.imports.total).toBe(1)
	expect(atrules.media.features.unique).toEqual({ 'min-width': { count: 1 } })
	expect(atrules.supports.total).toBe(1)
	expect(atrules.font_faces.total).toBe(1)
	expect(atrules.font_faces.items).toEqual([{ 'font-family': 'X', src: 'url(x.woff2)' }])
	expect(atrules.keyframes.defined).toEqual(['spin'])
	expect(atrules.keyframes.used).toEqual(['spin'])
	expect(atrules.layers.defined).toEqual(['base', 'theme'])
	expect(atrules.complexity.total).toBeGreaterThan(0)
})

test('counts the data URIs', () => {
	const { stylesheet } = summarize_analysis(rich_css) as any
	expect(stylesheet.embedded.total).toBe(1)
	expect(stylesheet.embedded.total_unique).toBe(1)
})

test('summarizes specificity', () => {
	const { specificity } = summarize_analysis(rich_css) as any
	expect(specificity.summary).toMatchObject({ total: 4, min: [0, 1, 0], max: [1, 0, 1] })
	expect(specificity.summary.mode).toBeDefined()
})
