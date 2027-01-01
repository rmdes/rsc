// @vitest-environment client
import { body } from '../../test/tiny-dom.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Draft, DraftStore } from './drafts.ts'

// The buttons below a post and the answers to an event, without a connection.
type Any = any // eslint-disable-line
const box = vi.hoisted(() => ({ store: null as unknown as DraftStore, loads: 0 }))
vi.mock('./drafts.ts', async (real) => {
	const all = ['all', 'get', 'put', 'change', 'remove'] as const
	return { ...(await real<typeof import('./drafts.ts')>()), idb: Object.fromEntries(all.map((k) => [k, (...a: unknown[]) => (box.store[k] as Any)(...a)])) }
})
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/'), data: { me: { user: { id: 'u1' }, isAnonymous: false } } } }))
vi.mock('$app/navigation', () => ({ goto: async () => {}, invalidateAll: async () => void box.loads++ }))
vi.stubGlobal('FormData', class extends FormData { constructor() { super() } }) // the fields of a form that is none
const { memory } = await import('./drafts.ts')
const { drafts } = await import('./drafts.svelte.ts')
const { default: ActionBar } = await import('./ActionBar.svelte')
const { default: EventAnswers } = await import('./EventAnswers.svelte')

const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r)); flushSync(); await tick() } }
const online = () => vi.stubGlobal('navigator', { onLine: true })
const flush = async () => { online(); await drafts.flush(); vi.stubGlobal('navigator', { onLine: false }) }
const json = (o: object, status = 200) => () => Response.json(o, { status })
const none = () => { throw new TypeError('no connection') }
let app: Any, asked: string[], act: () => Response, out: () => Response
beforeEach(async () => {
	vi.stubGlobal('BroadcastChannel', class { postMessage() {} })
	vi.stubGlobal('fetch', async (to: string) => (asked.push(to), to === '/act' ? act() : out()))
	asked = []
	act = out = none
	box.store = memory()
	box.loads = 0
	drafts.went = []
	drafts.note = ''
	vi.stubGlobal('navigator', { onLine: false })
	await drafts.begin('u1')
})
afterEach(async () => { if (app) await unmount(app); app = undefined })

const post = (over: object = {}) => ({ id: 'p1', title: null, content: 'Ice on the canals', url: null, publishedAt: '2026-12-31T00:00:00.000Z', source: 'local', author: { id: 'u2', handle: 'mia', displayName: 'Mia', kind: 'local' }, numbers: { reposts: 0, likes: 5, mine: { repost: null, like: null, bookmark: null } }, ...over })
async function show(c: Any, props: object) {
	const p = $state({ post: post(), named: 'by', ...props })
	app = mount(c, { target: body as Any, props: p as Any })
	await settle()
	return p
}
const button = (k: 'act' | 'is', v: string) => body.find((e) => e.nodeName === 'button' && e.getAttribute(`data-${k}`) === v)!
async function press(k: 'act' | 'is', v: string) {
	const e = Object.assign(new Event('submit', { cancelable: true }), { submitter: { dataset: { [k]: v } } })
	body.find((e) => e.nodeName === 'form')!.dispatchEvent(e)
	await settle()
}
const like = () => [button('act', 'like').getAttribute('aria-pressed'), button('act', 'like').getAttribute('aria-label')]
const said = () => body.find((e) => e.nodeName === 'p' && e.getAttribute('role') === 'status')!.textContent
const SAVED = "Saved. It goes out when you're connected.", NEEDS = 'That needs a connection.'
const on = (k: string) => body.find((e) => e.nodeName === 'button' && e.getAttribute('data-is') !== null && e.getAttribute('aria-pressed') === 'true')?.getAttribute(k)
const value = () => (button('is', on('data-is')!) as Any).value
const list = () => drafts.list.map((d: Draft) => [d.type, d.goes, d.state])

test.each([['no answer', none], ['502', () => new Response('<html>', { status: 502 })], ['503', json({ error: 'x' }, 503)]])('%s: the like waits, pressed and counted', async (_, how) => {
	act = how
	await show(ActionBar, {})
	await press('act', 'like')
	expect([like(), said(), drafts.note]).toEqual([['true', 'Like, 6: waits for a connection'], '', SAVED]) // in the line on top, once
	expect(drafts.list).toMatchObject([{ type: 'like', state: 'waiting', about: { post: 'p1', words: 'Mia: Ice on the canals' } }])
	expect(body.find((e) => e.nodeName === 'form')!.hasAttribute('data-waits')).toBe(true)
	await press('act', 'like')
	expect([like(), said(), list(), asked, drafts.note]).toEqual([['false', 'Like, 5'], 'Like: taken back', [], ['/act'], ''])
})

test('a refusal is shown, and nothing waits', async () => {
	act = json({ error: 'That post is no longer here.' }, 404)
	await show(ActionBar, {})
	await press('act', 'like')
	expect([like(), said(), list()]).toEqual([['false', 'Like, 5'], 'That post is no longer here.', []])
})

test('taking back what is out needs a connection', async () => {
	await show(ActionBar, { post: post({ numbers: { reposts: 0, likes: 5, mine: { repost: null, like: 'l1', bookmark: null } } }) })
	await press('act', 'like')
	expect([like(), said(), list()]).toEqual([['true', 'Like, 5'], NEEDS, []])
})

test('a page opened later shows it pressed; it goes out, and the next press takes that post back', async () => {
	await drafts.waitAct('p1', 'like', 'x')
	await show(ActionBar, {})
	expect(like()).toEqual(['true', 'Like, 6: waits for a connection'])
	out = json({ ok: true, id: 'l9', held: false, location: '/post/l9' })
	await flush()
	await settle()
	expect([like(), (button('act', 'like') as Any).value]).toEqual([['true', 'Like, 6'], 'l9'])
	act = json({ id: null })
	await press('act', 'like')
	expect(like()).toEqual(['false', 'Like, 5'])
})

test('refused on its way out: unpressed again; tried without an answer: it stays', async () => {
	await drafts.waitAct('p1', 'like', 'x')
	await show(ActionBar, {})
	await flush()
	await press('act', 'like')
	expect([like()[0], said()]).toEqual(['true', NEEDS])
	out = json({ error: 'That post is no longer here.' }, 404)
	await flush()
	await settle()
	expect([like(), list()]).toEqual([['false', 'Like, 5'], [['like', '', 'refused']]])
})

test('one with words is not taken back by one press', async () => {
	await drafts.waitAct('p1', 'like', 'x')
	await drafts.save({ ...drafts.list[0], content: 'so good' })
	await show(ActionBar, {})
	await press('act', 'like')
	expect([like()[0], said(), drafts.list.length]).toEqual(['true', 'It waits in Drafts, with your words.', 1])
	out = json({ ok: true, id: 'l9', held: false, location: '/post/l9' })
	await flush()
	await settle()
	expect(body.find((e) => e.getAttribute('data-act') === 'like')!.getAttribute('href')).toBe('/post/l9')
})

test('below a bare like it waits for the post that is about', async () => {
	await show(ActionBar, { post: post({ id: 'l1', content: '', act: { does: 'like', url: 'https://x/post/p9', words: false, gone: false, item: { id: 'p9', author: 'Zoe', person: true, title: 'Snow', text: '', picture: null } } }) })
	await press('act', 'repost')
	expect(drafts.list).toMatchObject([{ type: 'repost', about: { post: 'p9', words: 'Zoe: Snow' } }])
})

const event = (answer?: object) => post({ title: 'Meetup', numbers: { reposts: 0, likes: 0, mine: null, answer } })
test('answers: the second replaces the first, one goes out, and it can be changed', async () => {
	await show(EventAnswers, { post: event(), list: true })
	await press('is', 'yes')
	expect([on('data-is'), on('aria-label'), said(), drafts.note]).toEqual(['yes', 'Going: waits for a connection', '', SAVED])
	await press('is', 'maybe')
	expect([on('data-is'), list(), drafts.list[0].tried]).toEqual(['maybe', [['rsvp', 'maybe', 'waiting']], 0])
	out = json({ ok: true, id: 'r1', held: false, location: '/post/r1' })
	await flush()
	await settle()
	expect([on('data-is'), value(), list(), box.loads, asked]).toEqual(['maybe', 'r1', [], 1, ['/act', '/drafts']])
})

test('an answer that is out, changed without a connection, and back', async () => {
	await show(EventAnswers, { post: event({ id: 'r1', is: 'yes', words: false }) })
	await press('is', 'no')
	expect([on('data-is'), list()]).toEqual(['no', [['rsvp', 'no', 'waiting']]])
	await press('is', 'yes')
	expect([on('data-is'), value(), list(), said()]).toEqual(['yes', 'r1', [], 'Your answer: Going'])
	await press('is', 'yes')
	expect([on('data-is'), said(), list()]).toEqual(['yes', NEEDS, []])
	await press('is', 'no')
	await press('is', 'no')
	expect([on('data-is'), said(), list()]).toEqual(['yes', 'Taken back', []])
})

test.each([['like', ActionBar, 'act', 'like'], ['answer', EventAnswers, 'is', 'yes']] as const)('the %s may have arrived although its answer was lost: taking it back needs a connection', async (_, c, k, v) => {
	online()
	await show(c, { post: event() })
	await press(k, v)
	await press(k, v)
	expect([said(), list().length, button(k, v).getAttribute('aria-pressed')]).toEqual([NEEDS, 1, 'true'])
})

test('a like that is out while its draft still waits: both go', async () => {
	await drafts.waitAct('p1', 'like', 'x')
	await show(ActionBar, { post: post({ numbers: { reposts: 0, likes: 6, mine: { repost: null, like: 'l1', bookmark: null } } }) })
	act = json({ id: null })
	online()
	await press('act', 'like')
	expect([like(), said(), list()]).toEqual([['false', 'Like, 5'], 'Like: taken back', []])
})

test('an answer that is out with words, and changed: still no button that deletes it', async () => {
	await show(EventAnswers, { post: event({ id: 'r1', is: 'yes', words: true }) })
	await press('is', 'maybe')
	out = json({ ok: true, id: 'r1', held: false, location: '/post/r1' })
	await flush()
	await settle()
	const a = body.find((e) => e.nodeName === 'a' && e.getAttribute('href') === '/post/r1')
	expect([a?.textContent, button('is', 'maybe'), on('data-is')]).toEqual(['Maybe', undefined, undefined])
})

test('what went out is heard once: another one later does not press a button that was taken back since', async () => {
	await drafts.waitAct('p1', 'like', 'x')
	await show(ActionBar, {})
	out = json({ ok: true, id: 'l9', held: false, location: '/post/l9' })
	await flush()
	await settle()
	act = json({ id: null })
	await press('act', 'like')
	await drafts.waitAct('p2', 'like', 'x')
	await flush()
	await settle()
	expect([drafts.went.length, like()]).toEqual([2, ['false', 'Like, 5']])
})
