import { expect, test } from 'vitest'
import { read_r2_config } from './r2-config.ts'

const env = {
	R2_ACCOUNT_ID: 'abc123',
	R2_ACCESS_KEY_ID: 'key',
	R2_SECRET_ACCESS_KEY: 'very-secret',
	R2_BUCKET: 'bucket',
}

test('builds the account endpoint', () => {
	expect(read_r2_config(env)).toEqual({
		endpoint: 'https://abc123.r2.cloudflarestorage.com',
		bucket: 'bucket',
		access_key_id: 'key',
		secret_access_key: 'very-secret',
	})
})

test('R2_ENDPOINT replaces the account id', () => {
	const { R2_ACCOUNT_ID: _, ...rest } = env
	expect(
		read_r2_config({ ...rest, R2_ENDPOINT: 'https://abc.eu.r2.cloudflarestorage.com/' }).endpoint,
	).toBe('https://abc.eu.r2.cloudflarestorage.com')
})

test('names what is missing, never a value', () => {
	expect(() => read_r2_config({ ...env, R2_SECRET_ACCESS_KEY: ' ', R2_BUCKET: '' })).toThrow(
		'Missing R2_SECRET_ACCESS_KEY, R2_BUCKET: put them in apps/runner/.env (see .env.example) to use R2',
	)
	expect(() => read_r2_config({ R2_SECRET_ACCESS_KEY: 'very-secret' })).not.toThrow(/very-secret/)
})
