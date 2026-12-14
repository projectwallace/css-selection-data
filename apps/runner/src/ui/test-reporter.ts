import type { Reporter, RunSummary } from './reporter.ts'
import type { DashboardView } from './dashboard.ts'

export type RecordingReporter = Reporter & {
	started: { out: string; concurrency: number }[]
	views: DashboardView[]
	logs: string[]
	summaries: RunSummary[]
	closed: number
}

// A reporter that remembers what it was told
export function recording_reporter(interval_ms = 1_000_000): RecordingReporter {
	const reporter: RecordingReporter = {
		interval_ms,
		started: [],
		views: [],
		logs: [],
		summaries: [],
		closed: 0,
		start: (info) => void reporter.started.push(info),
		update: (view) => void reporter.views.push(view),
		log: (message) => void reporter.logs.push(message),
		stop: (summary) => void reporter.summaries.push(summary),
		close: () => void reporter.closed++,
	}
	return reporter
}
