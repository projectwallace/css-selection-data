import { expect, test } from 'vitest'
import {
	format_bytes,
	format_count,
	format_duration,
	format_percent,
	format_seconds,
	progress_bar,
	truncate,
} from './format.ts'

test('formats bytes with a unit that fits', () => {
	expect(format_bytes(0)).toBe('0 B')
	expect(format_bytes(1023)).toBe('1023 B')
	expect(format_bytes(1536)).toBe('1.5 KB')
	expect(format_bytes(482 * 1024)).toBe('482 KB')
	expect(format_bytes(18.4 * 1024 ** 3)).toBe('18.4 GB')
	expect(format_bytes(3 * 1024 ** 5)).toBe('3072 TB')
	expect(format_bytes(-5)).toBe('0 B')
})

test('formats counts, percentages and seconds', () => {
	expect(format_count(38_214)).toBe('38,214')
	expect(format_percent(0.3824)).toBe('38.2%')
	expect(format_seconds(2100)).toBe('2.1s')
})

test('formats durations in the two largest units', () => {
	expect(format_duration(0)).toBe('0s')
	expect(format_duration(42_000)).toBe('42s')
	expect(format_duration(185_000)).toBe('3m 05s')
	expect(format_duration((2 * 60 + 14) * 60_000)).toBe('2h 14m')
	expect(format_duration((52 * 60 + 5) * 60_000)).toBe('2d 4h')
})

test('draws a progress bar and keeps the ratio in range', () => {
	expect(progress_bar(0.5, 10)).toBe('█████░░░░░')
	expect(progress_bar(-1, 4)).toBe('░░░░')
	expect(progress_bar(7, 4)).toBe('████')
})

test('truncates with an ellipsis', () => {
	expect(truncate('abcdef', 6)).toBe('abcdef')
	expect(truncate('abcdef', 4)).toBe('abc…')
	expect(truncate('abcdef', 1)).toBe('a')
	expect(truncate('abcdef', 0)).toBe('')
})
