import { calculate_coverage, type Coverage } from '@projectwallace/css-code-coverage'

type LineCoverage = {
	total_lines: number
	covered_lines: number
	uncovered_lines: number
	line_coverage_ratio: number
}

export type CoverageSummary = LineCoverage & {
	total_stylesheets: number
	stylesheets: Array<LineCoverage & { url: string }>
}

function pick_lines(data: LineCoverage): LineCoverage {
	return {
		total_lines: data.total_lines,
		covered_lines: data.covered_lines,
		uncovered_lines: data.uncovered_lines,
		line_coverage_ratio: data.line_coverage_ratio,
	}
}

export function summarize_coverage(coverage: Coverage[]): CoverageSummary {
	const result = calculate_coverage(coverage)
	return {
		total_stylesheets: result.total_stylesheets,
		...pick_lines(result),
		stylesheets: result.coverage_per_stylesheet.map((sheet) =>
			Object.assign({ url: sheet.url }, pick_lines(sheet)),
		),
	}
}
