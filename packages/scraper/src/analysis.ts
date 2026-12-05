import { analyze, summarize, summarize_frequencies } from '@projectwallace/css-analyzer'
import {
	colors,
	durations,
	font_sizes,
	line_heights,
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

function counts_to_plain(counts: Counts): Json {
	const entries = [...counts.unique]
	const plain: { [key: string]: Json } = {
		total: counts.total,
		total_unique: counts.total_unique,
		...summarize(counts),
		unique: Object.fromEntries(entries.map(([item, entry]) => [String(item), entry.count])),
	}
	// Only numeric counts (sizes, nesting, specificity, ...) have a numeric summary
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
	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, to_plain(item)]))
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
	return to_plain(result) as AnalysisSummary
}
