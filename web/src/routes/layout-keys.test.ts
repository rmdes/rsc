import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// What a page's load returns covers what the layout gives under the same name, and the New window on every page
// reads `copies`: a page that returned its own list under it could not open (Edit, 2026-12-31).
test('no page covers the choice of copies that the layout gives', () => {
	const root = new URL('.', import.meta.url)
	const loads = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\+page(\.server)?\.ts$/.test(f))
	expect(loads.length).toBeGreaterThan(20)
	for (const f of loads) {
		const load = /export const load[\s\S]*?\n}\n/.exec(readFileSync(new URL(f, root), 'utf8'))?.[0] ?? ''
		expect(/[{,\s]copies\s*(:|,|\})/.test(load.replace(/\/\/.*/g, '')), f).toBe(false)
	}
})
