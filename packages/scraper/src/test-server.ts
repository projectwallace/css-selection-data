import { serve } from '@hono/node-server'
import type { Hono } from 'hono'
import type { Server } from 'node:http'

export type TestServer = {
	origin: string
	// Every request the server received, in order
	requests: { path: string; user_agent: string | null }[]
	close: () => Promise<void>
}

// Serves a Hono app on a free local port and records the requests it receives
export async function start_server(app: Hono): Promise<TestServer> {
	const requests: TestServer['requests'] = []
	return new Promise((resolve) => {
		const server = serve(
			{
				port: 0,
				hostname: '127.0.0.1',
				fetch(request) {
					requests.push({
						path: new URL(request.url).pathname,
						user_agent: request.headers.get('user-agent'),
					})
					return app.fetch(request)
				},
			},
			({ port }) =>
				resolve({
					origin: `http://127.0.0.1:${port}`,
					requests,
					close: () =>
						new Promise<void>((done) => {
							server.closeAllConnections()
							server.close(() => done())
						}),
				}),
		) as Server
	})
}
