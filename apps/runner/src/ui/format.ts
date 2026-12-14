const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

// 18.4 GB, 482 KB, 0 B
export function format_bytes(bytes: number): string {
	let value = Math.max(0, bytes)
	let unit = 0
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024
		unit++
	}
	const digits = unit === 0 || value >= 100 ? 0 : 1
	return `${Number(value.toFixed(digits))} ${UNITS[unit]}`
}

// 38,214
export function format_count(count: number): string {
	return Math.round(count).toLocaleString('en-US')
}

// 38.2%
export function format_percent(ratio: number): string {
	return `${(ratio * 100).toFixed(1)}%`
}

// 2.1s
export function format_seconds(ms: number): string {
	return `${(ms / 1000).toFixed(1)}s`
}

// 42s, 3m 05s, 2h 14m, 3d 4h
export function format_duration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000))
	if (seconds < 60) {
		return `${seconds}s`
	}
	const minutes = Math.floor(seconds / 60)
	if (minutes < 60) {
		return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
	}
	const hours = Math.floor(minutes / 60)
	if (hours < 48) {
		return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
	}
	return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

// ████████░░░░░░░░
export function progress_bar(ratio: number, width: number): string {
	const filled = Math.round(Math.min(1, Math.max(0, ratio)) * width)
	return '█'.repeat(filled) + '░'.repeat(width - filled)
}

// Cuts a string to `max` characters, with an ellipsis
export function truncate(text: string, max: number): string {
	if (text.length <= max) {
		return text
	}
	return max <= 1 ? text.slice(0, Math.max(0, max)) : `${text.slice(0, max - 1)}…`
}
