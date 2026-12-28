// Vitest runs without the kit plugin, so $app/env/private does not exist: this stands
// in for it, with the default from src/env.ts.
export const CORE_API_URL = process.env.CORE_API_URL || 'http://localhost:8787'
