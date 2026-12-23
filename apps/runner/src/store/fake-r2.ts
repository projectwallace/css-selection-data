import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { start_server, type TestServer } from '../test-server.ts'
import { create_r2_client, type R2Client, type R2ClientOptions } from './r2-client.ts'

export type FakeR2 = {
	server: TestServer
	client: (options?: R2ClientOptions) => R2Client
	// Key → body and upload time
	objects: Map<string, { body: Buffer; last_modified: number }>
	// Every request: method, key (or `?list`) and status
	log: string[]
	// The next `count` requests answer with `status` and an S3 error `code`
	fail_next(count: number, status: number, code?: string): void
	close(): Promise<void>
}

export const FAKE_SECRET = 'fake-secret-access-key-do-not-print'

function escape_xml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// An in-memory S3 bucket that speaks just enough of the protocol for the R2 client: PUT, GET and ListObjectsV2
// (`page_size` keys per page). Checks that uploads carry the SHA-256 of their body, like R2 does.
export async function start_fake_r2({ page_size = 1000 } = {}): Promise<FakeR2> {
	const objects: FakeR2['objects'] = new Map()
	const log: string[] = []
	let failures = { count: 0, status: 500, code: 'InternalError' }

	const app = new Hono()
	app.use(async (c, next) => {
		if (!c.req.header('authorization')?.startsWith('AWS4-HMAC-SHA256')) {
			return c.text('<Error><Code>AccessDenied</Code></Error>', 403)
		}
		if (failures.count > 0) {
			failures.count--
			return c.text(`<Error><Code>${failures.code}</Code></Error>`, failures.status as 500)
		}
		return next()
	})
	app.get('/bucket', (c) => {
		const prefix = c.req.query('prefix') ?? ''
		const after = c.req.query('continuation-token') ?? ''
		const keys = [...objects.keys()]
			.filter((key) => key.startsWith(prefix) && key > after)
			.toSorted()
		const page = keys.slice(0, page_size)
		const truncated = keys.length > page_size
		const contents = page
			.map((key) => {
				const object = objects.get(key)!
				return `<Contents><Key>${escape_xml(key)}</Key><Size>${object.body.length}</Size><LastModified>${new Date(object.last_modified).toISOString()}</LastModified></Contents>`
			})
			.join('')
		const next = truncated
			? `<NextContinuationToken>${escape_xml(page.at(-1)!)}</NextContinuationToken>`
			: ''
		return c.body(
			`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${contents}${next}</ListBucketResult>`,
			200,
			{ 'content-type': 'application/xml' },
		)
	})
	app.put('/bucket/*', async (c) => {
		const key = decodeURIComponent(c.req.path.slice('/bucket/'.length))
		const body = Buffer.from(await c.req.arrayBuffer())
		const sha256 = createHash('sha256').update(body).digest('hex')
		if (c.req.header('x-amz-content-sha256') !== sha256) {
			return c.text('<Error><Code>XAmzContentSHA256Mismatch</Code></Error>', 400)
		}
		objects.set(key, { body, last_modified: Date.now() })
		return c.body('', 200)
	})
	app.get('/bucket/*', (c) => {
		const object = objects.get(decodeURIComponent(c.req.path.slice('/bucket/'.length)))
		if (!object) {
			return c.text('<Error><Code>NoSuchKey</Code></Error>', 404)
		}
		return c.body(new Uint8Array(object.body), 200)
	})

	const logged = new Hono()
	logged.all('*', async (c) => {
		const response = await app.fetch(c.req.raw)
		const path = c.req.path.slice('/bucket'.length + 1)
		log.push(
			`${c.req.method} ${path === '' ? '?list' : decodeURIComponent(path)} ${response.status}`,
		)
		return response
	})
	const server = await start_server(logged)

	return {
		server,
		objects,
		log,
		client: (options) =>
			create_r2_client(
				{
					endpoint: server.origin,
					bucket: 'bucket',
					access_key_id: 'fake-key',
					secret_access_key: FAKE_SECRET,
				},
				{ retry_ms: 1, ...options },
			),
		fail_next(count, status, code = 'InternalError') {
			failures = { count, status, code }
		},
		close: () => server.close(),
	}
}
