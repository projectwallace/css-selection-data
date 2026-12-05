import { analyze, summarize, summarize_frequencies } from '@projectwallace/css-analyzer'
import {
	colors,
	durations,
	font_sizes,
	line_heights,
	summarize_specificity,
	timing_functions,
} from '@projectwallace/css-analyzer/collectors'
import {
	all_collectors,
	type ContextCountResult,
	type CountResult,
} from '@projectwallace/css-analyzer/presets'

type Json = string | number | boolean | Json[] | { [key: string]: Json }
export type AnalysisSummary = { [collector: string]: Json }

// Counters only have `by_context` when they were created with `contexts: true`
type Counts = CountResult<string | number> &
	Partial<Pick<ContextCountResult<string | number>, 'by_context'>>

function is_counts(value: unknown): value is Counts {
	return (
		typeof value === 'object' &&
		value !== null &&
		'unique' in value &&
		value.unique instanceof Map &&
		'total_unique' in value
	)
}

// Keys of a count result that are handled explicitly; any other key is a nested result (`selectors.complexity`, ...)
const COUNT_KEYS = new Set([
	'total',
	'total_unique',
	'unique',
	'sequence',
	'by_context',
	'locations',
])

function counts_to_plain(counts: Counts): { [key: string]: Json } {
	const entries = [...counts.unique]
	const plain: { [key: string]: Json } = {
		...Object.fromEntries(
			Object.entries(counts)
				.filter(([key]) => !COUNT_KEYS.has(key))
				.map(([key, item]) => [key, to_plain(item)]),
		),
		total: counts.total,
		total_unique: counts.total_unique,
		...summarize(counts),
		unique: Object.fromEntries(entries.map(([item, entry]) => [String(item), entry.count])),
	}
	// Only numeric counts (sizes, nesting, complexity, ...) have a numeric summary
	if (entries.length > 0 && entries.every(([item]) => typeof item === 'number')) {
		plain.summary = summarize_frequencies(
			new Map(entries.map(([item, entry]) => [item as number, entry.count])),
		)
	}
	if (counts.by_context) {
		plain.by_context = Object.fromEntries(
			[...counts.by_context].map(([context, scoped]) => [context, counts_to_plain(scoped)]),
		)
	}
	return plain
}

// Maps do not serialize, so everything that is not a plain value becomes an object
function to_plain(value: unknown): Json {
	if (is_counts(value)) {
		return counts_to_plain(value)
	}
	if (Array.isArray(value)) {
		return value.map((item) => to_plain(item))
	}
	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(
			Object.entries(value)
				.filter(([key]) => key !== 'locations')
				.map(([key, item]) => [key, to_plain(item)]),
		)
	}
	return value as Json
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
	const plain = to_plain(result) as { [collector: string]: any }
	// Specificities are `"a,b,c"` strings, so they need their own summary
	plain.specificity.summary = summarize_specificity(result.specificity)
	return plain
}
