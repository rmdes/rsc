// @vitest-environment client
import { body } from '../../test/tiny-dom.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Draft, DraftStore } from './drafts.ts'

// Logging out and switching: what goes from the device before the form is sent.
type Any = any // eslint-disable-line
const box = vi.hoisted(() => ({ store: null as unknown as DraftStore, all: undefined as undefined | (() => Promise<never>), remove: undefined as undefined | (() => Promise<never>) }))
vi.mock('./drafts.ts', async (real) => {
	const on = (k: 'all' | 'get' | 'put' | 'change' | 'remove') => (...a: unknown[]) => (k === 'all' || k === 'remove') && box[k] ? box[k]!() : (box.store[k] as Any)(...a)
	return { ...(await real<typeof import('./drafts.ts')>()), idb: { all: on('all'), get: on('get'), put: on('put'), change: on('change'), remove: on('remove') } }
})
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/'), data: {} } }))
vi.mock('$app/environment', () => ({ browser: false }))
const { memory, newDraft } = await import('./drafts.ts')
const { drafts } = await import('./drafts.svelte.ts')
const { question } = await import('./leave.ts')
const { default: AccountMenu } = await import('./AccountMenu.svelte')
const { default: Account } = await import('../routes/settings/account/+page.svelte')

const { default: Login } = await import('../routes/login/+page.svelte')

const HANGS = () => new Promise<never>(() => {}), THROWS = () => Promise.reject(new Error('disk'))
let app: Any, did: string[], yes: boolean, worker: 'answers' | 'hangs' | 'none' | 'throws'
const kept = async () => (await box.store.all()).map((d) => d.content)
beforeEach(async () => {
	did = []
	yes = true
	worker = 'answers'
	box.all = box.remove = undefined
	box.store = memory()
	vi.stubGlobal('BroadcastChannel', class { postMessage() {} })
	vi.stubGlobal('confirm', (q: string) => (did.push(q), yes))
	const active = { postMessage: (m: { leaves: number }, [port]: MessagePort[]) => {
		if (typeof m.leaves === 'number') did.push('pages')
		if (worker === 'answers') port.postMessage(0)
	} }
	;(document as Any).cookie = ''
	vi.stubGlobal('matchMedia', () => ({ matches: false }))
	vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => {
		if (worker === 'throws') throw new Error('refused')
		return worker === 'none' ? undefined : { active }
	} } })
	await drafts.begin('u1')
	for (const [member, content] of [['u1', 'a'], ['u1', 'b'], ['u2', 'c'], ['', 'd']]) await box.store.put(newDraft(member, { content }) as Draft)
})
afterEach(async () => {
	vi.useRealTimers()
	if (app) await unmount(app)
	app = undefined
})

const me = { user: { id: 'u1', displayName: 'Ann', handle: 'ann' }, isAnonymous: false }
const bob = { id: 'auth2', handle: 'bob', displayName: 'Bob', avatar: null }
const menu = (accounts?: object[]) => show(AccountMenu, { me, accounts })
const settings = () => show(Account, { form: null, data: { me, accounts: [{ ...bob, id: 'auth1', email: 'a@x.test', active: true }, { ...bob, email: 'b@x.test', active: false }] } })
function show(c: Any, props: object) {
	app = mount(c, { target: body as Any, props: props as Any })
	flushSync()
}
function press(action: string) {
	const form = body.find((e: Any) => e.nodeName === 'form' && e.getAttribute('action') === action)! as Any
	form.submit = () => did.push('sent')
	const e = new Event('submit', { cancelable: true })
	form.dispatchEvent(e)
	expect(e.defaultPrevented).toBe(true)
}
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 2)); await tick() } }
const go = async (action: string) => { press(action); await settle() }

test('the question', () => {
	expect([question(1), question(3)]).toEqual(['Your draft on this device will be deleted.', 'Your 3 drafts on this device will be deleted.'])
})
test.each([
	['the menu, the only account', () => menu(), '/login?/logout', 2, ['c', 'd']],
	['the menu, one of two', () => menu([bob]), '/settings/account?/logoutOne', 2, ['c', 'd']],
	['the menu, all', () => menu([bob]), '/login?/logout', 4, []],
	['the settings, one', settings, '?/logoutOne', 2, ['c', 'd']],
	['the settings, all', settings, '/login?/logout', 4, []]
])('logging out, %s: asks, then deletes, then sends', async (_, where, action, count, left) => {
	where()
	await go(action)
	expect([did, await kept()]).toEqual([[question(count), 'pages', 'sent'], left])
})
test.each([['the menu', () => menu([bob]), '/settings/account?/switch'], ['the settings', settings, '?/switch']])('switching in %s takes the pages only, and asks nothing', async (_, where, action) => {
	where()
	await go(action)
	expect([did, await kept()]).toEqual([['pages', 'sent'], ['a', 'b', 'c', 'd']])
})
test.each([[['u1', 'u2'], undefined, '2 drafts wait until you log in again.'], [['u1'], [], '1 draft waits until you log in again.'], [[], undefined, ''], [['u1'], [bob], '']])('the login page: drafts of %j, others signed in: %j', async (whose, accounts, words) => {
	box.store = memory()
	for (const m of ['', ...whose]) await box.store.put(newDraft(m, { content: m || 'v' }) as Draft)
	await drafts.begin('')
	show(Login, { form: null, data: { accounts } })
	const said = body.find((e: Any) => e.nodeName === 'p' && e.textContent.includes('until you log in'))
	expect(said?.textContent ?? '').toBe(words)
})
test('a draft that another tab begins while the question is open stays', async () => {
	menu()
	vi.stubGlobal('confirm', () => (void box.store.put(newDraft('u1', { content: 'new' }) as Draft), true))
	await go('/login?/logout')
	expect(await kept()).toEqual(['c', 'd', 'new'])
})
test('No: nothing is deleted or sent, and one can press again', async () => {
	menu()
	yes = false
	await go('/login?/logout')
	expect([did, (await kept()).length]).toEqual([[question(2)], 4])
	yes = true
	await go('/login?/logout')
	expect(did.at(-1)).toBe('sent')
})
test('no drafts of this account: no question; pressed twice: sent once', async () => {
	await drafts.forget(await drafts.of(['u1']))
	menu()
	press('/login?/logout')
	press('/login?/logout')
	await settle()
	expect(did).toEqual(['pages', 'sent'])
})
test.each(['none', 'throws'] as const)('a worker: %s', async (w) => {
	worker = w
	menu()
	await go('/login?/logout')
	expect(did).toEqual([question(2), 'sent'])
})
test('a store that throws: sent, and not one is deleted unasked', async () => {
	box.all = THROWS
	menu()
	await go('/login?/logout')
	expect([did, (await kept()).length]).toEqual([['pages', 'sent'], 4])
	box.all = undefined
	box.remove = THROWS
	await go('/login?/logout')
	expect(did.slice(2)).toEqual([question(2), 'pages', 'sent'])
})
test('whatever hangs: sent within two seconds', async () => {
	vi.useFakeTimers()
	worker = 'hangs'
	box.all = HANGS
	menu()
	press('/login?/logout')
	await vi.advanceTimersByTimeAsync(1990)
	expect(did).toEqual(['pages'])
	await vi.advanceTimersByTimeAsync(10)
	expect(did).toEqual(['pages', 'sent'])
})
