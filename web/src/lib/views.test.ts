import { expect, test } from 'vitest'
import { isPlace, isView, readViews, writeViews } from './views.ts'
import { isMode, isPalette, readLook } from './look.ts'

const FIRST = { local: 'full', federated: 'cards', personal: 'short', public: 'list', 'for-you': 'short', pages: 'short' }

test('views: the first choices stand where the cookie is missing, broken or hostile', () => {
	for (const cookie of [undefined, '', '_', '.', 'public', 'public.', '.full', 'public.wide', 'nowhere.full', '__proto__.full', 'constructor.full', 'public.constructor', 'public.__proto__', '%00"><script>', 'public.FULL', 'x'.repeat(100_000)]) {
		expect(readViews(cookie), cookie?.slice(0, 40)).toEqual(FIRST)
	}
	expect(({} as Record<string, unknown>).full).toBeUndefined()
	expect(Object.getPrototypeOf(readViews('__proto__.full'))).toBe(Object.prototype)
})

test('views: what is valid counts beside what is not, and comes back as written', () => {
	expect(readViews('evil.full_public.rich_local')).toEqual({ ...FIRST, public: 'rich' })
	const mine = { ...readViews(undefined), 'for-you': 'full', pages: 'list' } as const
	expect(readViews(writeViews(mine))).toEqual(mine)
	expect(writeViews(mine)).toMatch(/^[a-z._-]+$/) // nothing a cookie would have to escape
	// One reading does not change the first choices for the next.
	expect(readViews(undefined)).toEqual(FIRST)
})

test('look: only known values, the site\'s palette for who has none, RSC\'s for an unknown one', () => {
	expect(readLook('dark.nord', 'gruvbox')).toEqual({ mode: 'dark', palette: 'nord' })
	expect(readLook('light.', 'gruvbox')).toEqual({ mode: 'light', palette: 'gruvbox' })
	for (const cookie of [undefined, '', '.', 'evil.evil', '__proto__.__proto__', 'constructor.constructor', 'toString.valueOf', '"><script>."><script>', 'DARK.NORD']) {
		expect(readLook(cookie), cookie).toEqual({ mode: 'auto', palette: 'rsc' })
		expect(readLook(cookie, 'nord'), cookie).toEqual({ mode: 'auto', palette: 'nord' })
	}
	for (const site of [null, 5, 'evil', 'constructor', { nord: 1 }, ['nord']]) expect(readLook(undefined, site).palette).toBe('rsc')
})

test('no name of an object\'s own machinery is a view, place, mode or palette', () => {
	for (const is of [isView, isPlace, isMode, isPalette]) for (const v of ['__proto__', 'constructor', 'toString', '', null, undefined, 0, ['full'], new File([], 'nord')]) expect(is(v)).toBe(false)
})
