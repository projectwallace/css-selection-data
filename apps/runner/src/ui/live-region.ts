export interface LiveStream {
	write(text: string): unknown
	columns?: number
	rows?: number
}

const HIDE_CURSOR = '\u001B[?25l'
const SHOW_CURSOR = '\u001B[?25h'

// A block of lines at the bottom of the terminal that is redrawn in place. Lines printed with `print` scroll
// up above it.
export function create_live_region(stream: LiveStream) {
	let height = 0
	let lines: string[] = []

	// Moves back to the top of the block and clears it
	function rewind(): string {
		return height === 0 ? '' : `\u001B[${height}F\u001B[0J`
	}
	function draw(): string {
		height = lines.length
		return lines.length === 0 ? '' : `${lines.join('\n')}\n`
	}

	return {
		width: () => stream.columns ?? 80,
		height: () => stream.rows ?? 24,
		// Replaces the block. One write, so the terminal never shows a half-drawn block.
		render(next: string[]) {
			const prefix = height === 0 ? HIDE_CURSOR : ''
			const clear = rewind()
			lines = next
			stream.write(prefix + clear + draw())
		},
		// Prints a line above the block
		print(text: string) {
			const clear = rewind()
			stream.write(`${clear}${text}\n${draw()}`)
		},
		// Removes the block and gives the cursor back
		close() {
			stream.write(rewind() + SHOW_CURSOR)
			height = 0
			lines = []
		},
	}
}
