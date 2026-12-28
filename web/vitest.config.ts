import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
	plugins: [svelte()],
	test: { include: ['src/**/*.test.ts'] },
	resolve: {
		alias: {
			'$app/env/private': new URL('./test/env-stub.ts', import.meta.url).pathname
		}
	}
})
