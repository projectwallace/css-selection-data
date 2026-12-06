import { analyze } from '@projectwallace/css-analyzer'
import {
	colors,
	durations,
	font_sizes,
	line_heights,
	timing_functions,
} from '@projectwallace/css-analyzer/collectors'
import { all_collectors } from '@projectwallace/css-analyzer/presets'

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type AnalysisSummary = { [collector: string]: Json }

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
	// Results hold Maps, which JSON.stringify drops
	return JSON.parse(
		JSON.stringify(result, (_, value) =>
			value instanceof Map ? Object.fromEntries(value) : value,
		),
	)
}
