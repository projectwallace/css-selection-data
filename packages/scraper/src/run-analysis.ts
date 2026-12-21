import { Worker } from 'node:worker_threads'
import type { Coverage } from '@projectwallace/css-code-coverage'
import type { AnalysisSummary } from './analysis.ts'
import type { CoverageSummary } from './coverage.ts'

export type AnalysisInput = { css: string; coverage: Coverage[] }
export type AnalysisOutput = { analysis: AnalysisSummary; coverage: CoverageSummary }

// Analyzing is synchronous and some CSS takes (nearly) forever. In a thread of its own it can't block the
// timers of the caller, and it can be killed: abort `signal` to do that.
export async function run_analysis(
	input: AnalysisInput,
	signal?: AbortSignal,
): Promise<AnalysisOutput> {
	signal?.throwIfAborted()
	const worker = new Worker(new URL('analysis-worker.ts', import.meta.url), { workerData: input })
	let on_abort: (() => void) | undefined
	try {
		return await new Promise<AnalysisOutput>((resolve, reject) => {
			on_abort = () => reject(signal?.reason)
			signal?.addEventListener('abort', on_abort, { once: true })
			worker.once('message', resolve)
			worker.once('error', reject)
			worker.once('exit', (code) => reject(new Error(`analysis stopped with exit code ${code}`)))
		})
	} finally {
		if (on_abort) {
			signal?.removeEventListener('abort', on_abort)
		}
		await worker.terminate()
	}
}
