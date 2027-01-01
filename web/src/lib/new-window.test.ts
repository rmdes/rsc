import { beforeEach, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { lacks, unanswered } from './composer.svelte.ts'
import { lastKnown } from './known.ts'

const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> }, pictures: [] as { start: unknown[]; changed: (list: unknown[]) => void }[] }))
vi.mock('$app/state', () => at)
vi.mock('./PictureFields.svelte', () => ({ default: (_: unknown, props: (typeof at.pictures)[0]) => void at.pictures.push(props) }))
const { default: NewFields } = await import('./NewFields.svelte')
const html = (props: object) => render(NewFields as never, { props } as never).body.replace(/<!--.*?-->/g, '')
beforeEach(() => { at.page.data = {}; at.pictures = [] })

test('"Next" had no answer: none at all, or core gave none', () => {
	expect([{ type: 'error' }, ...[502, 503, 504, 500, 401, 429].map((status) => ({ type: 'failure', status })), { type: 'success', status: 200 }].map(unanswered)).toEqual([true, true, true, true, false, false, false, false])
})

test('what is missing is said before it is sent', () => {
	const of = (over: object) => lacks({ type: 'note', title: '', content: '', goes: '', event: false, pictures: 0, ...over })
	expect([of({ type: 'article', title: '  ', content: 'x' }), of({ type: 'event', title: ' ' })]).toEqual(['Give your article a title.', 'Give your event a name.'])
	expect([of({ type: 'event', title: 'Walk' }), of({ type: 'article', title: 'Ice', content: ' ' }), of({ content: 'x' }), of({ type: 'like' })]).toEqual(['', 'Write something first.', '', ''])
	expect([of({ type: 'photo' }), of({ type: 'photo', pictures: 1 }), of({ type: 'rsvp' }), of({ type: 'rsvp', goes: 'yes' })]).toEqual(['Add a picture first.', '', 'Choose an answer.', ''])
	expect([of({ type: 'reply', event: true }), of({ type: 'reply', event: true, goes: 'no' }), of({ type: 'reply', goes: 'no' })]).toEqual(['Choose an answer or write something.', '', 'Write something first.'])
})

test('while core does not say who it is, it is who it was', () => {
	const known = lastKnown<string | null>()
	expect([known(true, null), known(undefined, 'ann'), known(true, null), known(undefined, null), known(true, 'x')]).toEqual([undefined, 'ann', 'ann', null, null])
})

test('a draft has the ticks of one kind of boxes: those of the other kind are not ticked by themselves', () => {
	at.page.data = { copies: { form: 'f', member: 'u1', acts: null, networks: [{ network: 'site', ticked: true, address: 'ann.example' }, { network: 'mastodon', ticked: true, address: 'a' }] } }
	const ticked = (props: object) => [...html(props).matchAll(/value="(\w+)" checked/g)].map((m) => m[1])
	expect(ticked({ type: 'note' })).toEqual(['site', 'mastodon', 'site'])
	expect(ticked({ type: 'note', kept: { pictures: [], copies: null } })).toEqual(['site', 'mastodon', 'site'])
	expect(ticked({ type: 'note', kept: { pictures: [], copies: ['mastodon'] } })).toEqual(['mastodon'])
	expect(ticked({ type: 'like', kept: { pictures: [], copies: [] } })).toEqual([])
})

test('pictures that come back begin with what is there now', () => {
	const pictured = vi.fn()
	html({ type: 'photo', pictures: { perPost: 4, maxMb: 10 }, kept: { pictures: ['old'], copies: null }, pictured })
	const [props] = at.pictures
	expect(props.start).toEqual(['old'])
	props.changed(['old', 'new'])
	expect([props.start, pictured.mock.lastCall]).toEqual([['old', 'new'], [['old', 'new']]])
})
