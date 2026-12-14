import { expect, test } from 'vitest'
import { create_live_region } from './live-region.ts'

function setup() {
	const written: string[] = []
	const region = create_live_region({ write: (text) => written.push(text), columns: 100, rows: 40 })
	return { written, region }
}

test('draws a block, then replaces it in place', () => {
	const { written, region } = setup()
	region.render(['one', 'two'])
	region.render(['three'])
	expect(written).toEqual(['\u001B[?25lone\ntwo\n', '\u001B[2F\u001B[0Jthree\n'])
})

test('prints a line above the block and draws the block again', () => {
	const { written, region } = setup()
	region.render(['one', 'two'])
	region.print('hello')
	expect(written[1]).toBe('\u001B[2F\u001B[0Jhello\none\ntwo\n')
})

test('prints plainly when there is no block yet', () => {
	const { written, region } = setup()
	region.print('hello')
	expect(written).toEqual(['hello\n'])
})

test('removes the block and shows the cursor again', () => {
	const { written, region } = setup()
	region.render(['one', 'two'])
	region.close()
	expect(written[1]).toBe('\u001B[2F\u001B[0J\u001B[?25h')
	// Nothing left to clear
	region.close()
	expect(written[2]).toBe('\u001B[?25h')
})

test('reports the size of the terminal', () => {
	const { region } = setup()
	expect([region.width(), region.height()]).toEqual([100, 40])
})
