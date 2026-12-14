import { statfs } from 'node:fs/promises'

export interface DiskGuard {
	// False when the volume has less free space than the floor
	ok(): Promise<boolean>
}

export type DiskGuardOptions = {
	path: string
	min_free_bytes: number
	statfs_fn?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>
	now?: () => number
	// Free space is looked up at most this often
	ttl_ms?: number
}

export function create_disk_guard(options: DiskGuardOptions): DiskGuard {
	const { path, min_free_bytes, statfs_fn = statfs, now = Date.now, ttl_ms = 5_000 } = options
	let checked_at = -Infinity
	let last = true
	return {
		async ok() {
			if (now() - checked_at < ttl_ms) {
				return last
			}
			checked_at = now()
			try {
				const { bavail, bsize } = await statfs_fn(path)
				last = Number(bavail) * Number(bsize) >= min_free_bytes
			} catch {
				// Not being able to look up the free space is no reason to stop; a full disk still stops us (ENOSPC)
				last = true
			}
			return last
		},
	}
}

// Free space on the volume of `path`, or undefined when it cannot be looked up
export async function free_disk_bytes(path: string): Promise<number | undefined> {
	try {
		const { bavail, bsize } = await statfs(path)
		return Number(bavail) * Number(bsize)
	} catch {
		return undefined
	}
}
