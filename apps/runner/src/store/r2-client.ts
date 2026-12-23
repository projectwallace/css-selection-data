import { AwsClient } from 'aws4fetch'
import { createHash } from 'node:crypto'
import { sleep as default_sleep } from '../sleep.ts'
import type { R2Config } from './r2-config.ts'
import { StoreUnavailableError } from './store-error.ts'

type R2Object = {
	key: string
	size: number
	// Milliseconds since the epoch: when the object was uploaded
	last_modified: number
}

export interface R2Client {
	put(key: string, body: Buffer, content_type?: string): Promise<void>
	// undefined when there is no such object
	get(key: string): Promise<Buffer | undefined>
	// Every object whose key starts with `prefix`, in key order
	list(prefix: string): AsyncIterable<R2Object>
}

export type R2ClientOptions = {
	// How often a request is tried before giving up. Only network errors, 429 and 5xx are tried again.
	attempts?: number
	// The first wait between attempts; it doubles every time
	retry_ms?: number
	// A request that takes longer is aborted and tried again. Large uploads over a slow line need minutes.
	timeout_ms?: number
	sleep?: (ms: number) => Promise<void>
}

// Responses that may go away by themselves
function is_transient(status: number): boolean {
	return status === 429 || status >= 500
}

// The <Code> of an S3 error body says more than the status (SignatureDoesNotMatch, NoSuchBucket, ...)
function error_code(xml: string): string | undefined {
	return /<Code>([^<]+)<\/Code>/.exec(xml)?.[1]
}

function decode_xml(text: string): string {
	return text.replaceAll(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => {
		switch (name) {
			case 'lt':
				return '<'
			case 'gt':
				return '>'
			case 'quot':
				return '"'
			case 'apos':
				return "'"
			default:
				return '&'
		}
	})
}

function tag(xml: string, name: string): string | undefined {
	const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)
	return match ? decode_xml(match[1]!) : undefined
}

// One page of a ListObjectsV2 answer
function parse_list(xml: string): { objects: R2Object[]; next?: string } {
	const objects: R2Object[] = []
	for (const [, contents] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
		const key = tag(contents!, 'Key')
		if (key === undefined) {
			continue
		}
		objects.push({
			key,
			size: Number(tag(contents!, 'Size') ?? 0),
			last_modified: Date.parse(tag(contents!, 'LastModified') ?? '') || 0,
		})
	}
	const next = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : undefined
	return next === undefined ? { objects } : { objects, next }
}

function encode_key(key: string): string {
	return key
		.split('/')
		.map((part) => encodeURIComponent(part))
		.join('/')
}

// Talks S3 to one R2 bucket. Every failure comes out as a StoreUnavailableError, after retrying the ones that may
// go away. Messages name the method, the key and what R2 said, never the credentials or the signed headers.
export function create_r2_client(config: R2Config, options: R2ClientOptions = {}): R2Client {
	const { attempts = 5, retry_ms = 500, timeout_ms = 5 * 60_000, sleep = default_sleep } = options
	const aws = new AwsClient({
		accessKeyId: config.access_key_id,
		secretAccessKey: config.secret_access_key,
		service: 's3',
		region: 'auto',
		// We retry ourselves, with our own errors
		retries: 0,
	})
	const base = `${config.endpoint}/${encodeURIComponent(config.bucket)}`

	// `ok` lists the statuses that are an answer, not an error (404 for a missing object)
	async function request(
		what: string,
		url: string,
		init: { method: string; body?: Buffer; headers?: Record<string, string> },
		ok: (status: number) => boolean = (status) => status >= 200 && status < 300,
	): Promise<Response> {
		let last = ''
		for (let attempt = 1; attempt <= attempts; attempt++) {
			if (attempt > 1) {
				await sleep(retry_ms * 2 ** (attempt - 2) * (0.5 + Math.random()))
			}
			let response: Response
			try {
				response = await aws.fetch(url, {
					method: init.method,
					...(init.headers ? { headers: init.headers } : {}),
					...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}),
					signal: AbortSignal.timeout(timeout_ms),
				})
			} catch (error) {
				// Network error or timeout: always worth another try
				last =
					error instanceof Error
						? ((error.cause as Error | undefined)?.message ?? error.message)
						: String(error)
				continue
			}
			if (ok(response.status)) {
				return response
			}
			const body = await response.text().catch(() => '')
			last = `${response.status}${error_code(body) ? ` ${error_code(body)}` : ''}`
			if (!is_transient(response.status)) {
				break
			}
		}
		// R2 says AccessDenied, without more, for a token without access to this bucket and for an EU bucket on the
		// default endpoint
		const hint = last.endsWith('AccessDenied')
			? ' (is the token allowed on this bucket? For a bucket with EU jurisdiction set R2_ENDPOINT to https://<account_id>.eu.r2.cloudflarestorage.com)'
			: ''
		throw new StoreUnavailableError(`R2 ${what} failed: ${last}${hint}`)
	}

	return {
		async put(key, body, content_type = 'application/octet-stream') {
			// A signed hash of the body: R2 refuses the upload when the bytes that arrive are not the bytes we sent
			const sha256 = createHash('sha256').update(body).digest('hex')
			await request(`PUT ${key}`, `${base}/${encode_key(key)}`, {
				method: 'PUT',
				body,
				headers: { 'content-type': content_type, 'x-amz-content-sha256': sha256 },
			})
		},

		async get(key) {
			const response = await request(
				`GET ${key}`,
				`${base}/${encode_key(key)}`,
				{ method: 'GET' },
				(status) => status === 200 || status === 404,
			)
			if (response.status === 404) {
				await response.body?.cancel()
				return undefined
			}
			return Buffer.from(await response.arrayBuffer())
		},

		async *list(prefix) {
			let token: string | undefined
			do {
				const params = new URLSearchParams({ 'list-type': '2', prefix })
				if (token !== undefined) {
					params.set('continuation-token', token)
				}
				const response = await request(`LIST ${prefix}`, `${base}?${params}`, { method: 'GET' })
				const page = parse_list(await response.text())
				yield* page.objects
				token = page.next
			} while (token !== undefined)
		},
	}
}
