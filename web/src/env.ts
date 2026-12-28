import { defineEnvVars } from '@sveltejs/kit/env'

export const variables = defineEnvVars({
	// Where web reaches core, server-side only.
	CORE_API_URL: { schema: (value) => value || 'http://localhost:8787' }
})
