import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Route = { status?: number; type: string; body: string; delay?: number }
export type TestServer = {
	origin: string
	// Every request the server received, in order
	requests: { path: string; user_agent: string | undefined }[]
	close: () => Promise<void>
}

export async function start_server(routes: Record<string, Route>): Promise<TestServer> {
	const requests: TestServer['requests'] = []
	const server: Server = createServer((request, response) => {
		const path = request.url ?? '/'
		requests.push({ path, user_agent: request.headers['user-agent'] })
		const route = routes[path]
		setTimeout(() => {
			if (route === undefined) {
				response.writeHead(404).end()
				return
			}
			response.writeHead(route.status ?? 200, { 'content-type': route.type }).end(route.body)
		}, route?.delay ?? 0)
	})
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	const { port } = server.address() as AddressInfo
	return {
		origin: `http://127.0.0.1:${port}`,
		requests,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections()
				server.close(() => resolve())
			}),
	}
}
