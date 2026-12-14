import { analyze, summarize, summarize_frequencies } from '@projectwallace/css-analyzer'
import {
	colors,
	durations,
	font_sizes,
	line_heights,
	summarize_specificity,
	timing_functions,
} from '@projectwallace/css-analyzer/collectors'
import { all_collectors, type CountResult } from '@projectwallace/css-analyzer/presets'

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type AnalysisSummary = { [collector: string]: Json }

function is_counts(value: unknown): value is CountResult<string | number> {
	return (
		typeof value === 'object' &&
		value !== null &&
		Object.hasOwn(value, 'unique') &&
		Object.hasOwn(value, 'total_unique')
	)
}

// Results hold Maps, which JSON.stringify drops, and no summaries, so add those here
function replacer(_: string, value: unknown): unknown {
	if (value instanceof Map) {
		return Object.fromEntries(value)
	}
	if (!is_counts(value)) {
		return value
	}
	const entries = [...value.unique]
	// Only numeric counts (sizes, nesting, complexity, ...) have a numeric summary
	const numeric = entries.length > 0 && entries.every(([item]) => typeof item === 'number')
	const result: { [key: string]: unknown } = Object.assign({}, value, summarize(value))
	result.unique = Object.fromEntries(entries.map(([item, entry]) => [String(item), entry.count]))
	if (numeric) {
		result.summary = summarize_frequencies(
			new Map(entries.map(([item, entry]) => [item as number, entry.count])),
		)
	}
	return result
}

export function summarize_analysis(css: string): AnalysisSummary {
	// analyze_all() does not expose `normalize`, so set it explicitly on the collectors that have it
	const result = analyze(css, {
		...all_collectors(),
		colors: colors({ contexts: true, property: 'normalized', normalize: 'lowercase' }),
		durations: durations({ normalize: 'lowercase' }),
		font_sizes: font_sizes({ normalize: 'lowercase' }),
		line_heights: line_heights({ normalize: 'lowercase' }),
		timing_functions: timing_functions({ normalize: 'lowercase' }),
	})
	const plain = JSON.parse(JSON.stringify(result, replacer))
	// Specificities are `"a,b,c"` strings, so they need their own summary
	plain.specificity.summary = summarize_specificity(result.specificity)
	return plain
}
