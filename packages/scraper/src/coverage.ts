import { calculate_coverage, type Coverage } from '@projectwallace/css-code-coverage'

// Bytes are measured on the prettified CSS (like the lines), so they are not the shipped file size
type CoverageNumbers = {
	total_lines: number
	covered_lines: number
	uncovered_lines: number
	line_coverage_ratio: number
	total_bytes: number
	covered_bytes: number
	uncovered_bytes: number
	byte_coverage_ratio: number
}

export type CoverageSummary = CoverageNumbers & {
	total_stylesheets: number
	stylesheets: Array<CoverageNumbers & { url: string }>
}

function pick_numbers(data: CoverageNumbers): CoverageNumbers {
	return {
		total_lines: data.total_lines,
		covered_lines: data.covered_lines,
		uncovered_lines: data.uncovered_lines,
		line_coverage_ratio: data.line_coverage_ratio,
		total_bytes: data.total_bytes,
		covered_bytes: data.covered_bytes,
		uncovered_bytes: data.uncovered_bytes,
		byte_coverage_ratio: data.byte_coverage_ratio,
	}
}

export function summarize_coverage(coverage: Coverage[]): CoverageSummary {
	const result = calculate_coverage(coverage)
	return {
		total_stylesheets: result.total_stylesheets,
		...pick_numbers(result),
		stylesheets: result.coverage_per_stylesheet.map((sheet) =>
			Object.assign({ url: sheet.url }, pick_numbers(sheet)),
		),
	}
}
