import { run } from './run.ts'

const urls = process.argv.slice(2)
const results = await run(urls.length > 0 ? urls : ['https://example.com'])

// Placeholder: write the results to remote storage here (destination still to be decided)
process.stdout.write(JSON.stringify(results, undefined, 2) + '\n')
