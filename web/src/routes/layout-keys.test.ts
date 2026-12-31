import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseSync } from 'vite'

// What a page's load returns covers, in page.data, what the layout gives under the same name, and the New window on
// every page reads `copies` there: a page that returned its own list under it could not open (Edit, 2026-12-31).
// Allowed, with the reason:
const COVERED: Record<string, string[]> = {
	// The same tab, worked out by the same resolveTab; and one id for each form that is drawn, as the layout gives.
	'+page.server.ts': ['tab', 'subscribeCommandId'],
	// The layout's own `me`, handed on.
	'settings/+page.server.ts': ['me'],
	// All accounts, with their email. The menu has the other ones from the layout's own data, not from page.data.
	'settings/account/+page.server.ts': ['accounts']
}

type Node = { type: string; [key: string]: any }
const root = new URL('.', import.meta.url)

// The names in what `load` returns, also through `...rest` of an object written in the same file.
function returned(file: string): string[] {
	const names = new Set<string>()
	const consts = new Map<string, Node>()
	const returns: Node[] = []
	let load: Node | undefined
	const walk = (n: Node, see: (n: Node) => void) => {
		see(n)
		for (const v of Object.values(n)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') walk(c, see)
	}
	walk(parseSync(file, readFileSync(new URL(file, root), 'utf8')).program as unknown as Node, (n) => {
		if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !n.init) return
		consts.set(n.id.name, n.init)
		if (n.id.name === 'load') load = n.init
	})
	const read = (n: Node | undefined): void => {
		if (!n) return
		if (n.type === 'ObjectExpression') for (const p of n.properties) p.type === 'SpreadElement' ? read(p.argument) : names.add(p.key.name ?? p.key.value)
		else if (n.type === 'Identifier') read(consts.get(n.name))
		else if (n.type === 'ConditionalExpression') { read(n.consequent); read(n.alternate) }
		else if (n.type === 'LogicalExpression') { read(n.left); read(n.right) }
		else if (n.expression) read(n.expression) // brackets, `satisfies`, `as`
	}
	if (load) walk(load, (n) => {
		if (n.type === 'ReturnStatement' && n.argument) returns.push(n.argument)
	})
	returns.forEach(read)
	return [...names]
}

test('no page covers what the layout gives, but where it is meant', () => {
	const given = returned('+layout.server.ts')
	for (const name of ['me', 'copies', 'site', 'look', 'views', 'tab']) expect(given).toContain(name)
	const loads = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\+(page|layout)(\.server)?\.ts$/.test(f) && f !== '+layout.server.ts')
	expect(loads.length).toBeGreaterThan(20)
	expect(returned('settings/account/+page.server.ts')).toContain('saved') // `satisfies` around it
	expect(returned('new/+page.server.ts')).toContain('looked') // through `...page`
	const covered = loads.map((f) => [f, returned(f).filter((name) => given.includes(name))] as const).filter(([, names]) => names.length)
	expect(Object.fromEntries(covered)).toEqual(COVERED)
})
