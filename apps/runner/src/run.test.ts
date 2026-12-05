import { expect, test } from 'vitest'
import { run } from './run.ts'

test('scrapes every url', { timeout: 15_000 }, async () => {
	const urls = ['data:text/html,<a>one</a>', 'data:text/html,<a>two</a>']
	expect(await run(urls)).toEqual(urls.map((url) => ({ url, selectors: [] })))
})
