import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
	plugins: [svelte()],
	test: { include: ['src/**/*.test.ts'], server: { deps: { inline: ['svelte'] } } },
	// For test/client-env.ts only: the Svelte that runs effects.
	environments: { client: { resolve: { conditions: ['browser'] } } },
	resolve: {
		alias: {
			'$app/env/private': new URL('./test/env-stub.ts', import.meta.url).pathname,
			'vitest-environment-client': new URL('./test/client-env.ts', import.meta.url).pathname
		}
	}
})
