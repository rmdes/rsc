import type { Environment } from 'vitest/runtime'

// Runes as in a browser: everything else in the tests is compiled for the server, where no effect runs.
export default { name: 'client', viteEnvironment: 'client', setup: () => ({ teardown() {} }) } satisfies Environment
