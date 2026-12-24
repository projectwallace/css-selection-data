// Up whenever the internet is: an answer from any of them means our own network works
const PROBE_URLS = [
	'https://www.cloudflare.com/cdn-cgi/trace',
	'https://www.google.com/generate_204',
]

// Whether we can reach the internet at all. Any HTTP answer counts; only network errors and timeouts do not.
export async function network_ok(urls = PROBE_URLS, timeout_ms = 5_000): Promise<boolean> {
	try {
		await Promise.any(
			urls.map(async (url) => {
				const response = await fetch(url, {
					method: 'HEAD',
					signal: AbortSignal.timeout(timeout_ms),
				})
				await response.body?.cancel()
			}),
		)
		return true
	} catch {
		return false
	}
}
