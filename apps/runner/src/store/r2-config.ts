export type R2Config = {
	endpoint: string
	bucket: string
	access_key_id: string
	secret_access_key: string
}

const REQUIRED = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'] as const

// Reads the R2 credentials from the environment (`.env` in this folder, loaded by `pnpm start`). Errors name the
// missing variables, never their values.
export function read_r2_config(env: NodeJS.ProcessEnv = process.env): R2Config {
	// R2_ENDPOINT replaces the account endpoint, e.g. for an EU bucket (https://<account>.eu.r2.cloudflarestorage.com)
	const custom_endpoint = env.R2_ENDPOINT?.trim()
	const missing = REQUIRED.filter(
		(name) => !env[name]?.trim() && !(custom_endpoint && name === 'R2_ACCOUNT_ID'),
	)
	if (missing.length > 0) {
		throw new Error(
			`Missing ${missing.join(', ')}: put them in apps/runner/.env (see .env.example) to use R2`,
		)
	}
	const endpoint =
		custom_endpoint || `https://${env.R2_ACCOUNT_ID!.trim()}.r2.cloudflarestorage.com`
	return {
		endpoint: endpoint.replace(/\/+$/, ''),
		bucket: env.R2_BUCKET!.trim(),
		access_key_id: env.R2_ACCESS_KEY_ID!.trim(),
		secret_access_key: env.R2_SECRET_ACCESS_KEY!.trim(),
	}
}
