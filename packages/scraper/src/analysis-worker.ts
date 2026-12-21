import { parentPort, workerData } from 'node:worker_threads'
import { summarize_analysis } from './analysis.ts'
import { summarize_coverage } from './coverage.ts'
import type { AnalysisInput, AnalysisOutput } from './run-analysis.ts'

const { css, coverage } = workerData as AnalysisInput
const output: AnalysisOutput = {
	analysis: summarize_analysis(css),
	coverage: summarize_coverage(coverage),
}
parentPort?.postMessage(output)
