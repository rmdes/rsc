import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
	// For test/client-env.ts only: these are mocked wherever they are used, and that environment wants a file.
	plugins: [svelte(), {
		name: 'app-stubs',
		enforce: 'pre',
		resolveId(id) {
			const file = { '$app/forms': './test/app-forms.ts', '$app/navigation': './test/env-stub.ts', '$app/state': './test/app-state.ts' }[id]
			if (file && this.environment.name === 'client') return new URL(file, import.meta.url).pathname
		}
	}],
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
