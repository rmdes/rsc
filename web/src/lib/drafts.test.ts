import { expect, test } from 'vitest'
import { adopted, edited, following, formOf, fromOld, isEmpty, marksOf, memory, newDraft, published, restoredText, settle, type Draft } from './drafts.ts'
import { lacks } from './composer.svelte.ts'
import { noWhen, zoneAt } from './events.ts'

const d = (over: Partial<Draft> = {}) => newDraft('u1', { content: 'hi', ...over })

test('an edit after a try takes a new number and remembers the old one; before a try it does not', () => {
	const open = d(), same = edited(open, { content: 'a' })
	expect([same.number, same.was]).toEqual([open.number, []])
	const tried = { ...d(), state: 'waiting' as const, tried: 5 }, next = edited(tried, { content: 'b' })
	expect(next).toMatchObject({ state: 'open', tried: 0, was: [tried.number], content: 'b' })
	expect(next.number).not.toBe(tried.number)
})

test('empty: a waiting like is not; an event with only a day is not', () => {
	expect(isEmpty(newDraft('u1'), 0)).toBe(true)
	expect(isEmpty(newDraft('u1'), 1)).toBe(false)
	expect(isEmpty(newDraft('u1', { type: 'like', state: 'waiting' }), 0)).toBe(false)
	expect(isEmpty(newDraft('u1', { type: 'event', when: { ...noWhen(), day: '2027-01-23' } }), 0)).toBe(false)
	expect(isEmpty(newDraft('u1', { type: 'bookmark', about: { url: 'https://a.example/' } }), 0)).toBe(false)
})

test('the form has what /new?/publish reads', () => {
	const f = formOf(d({ type: 'reply', about: { post: 'p1', answers: 'w1' }, copies: ['mastodon'], tried: 3, was: ['n0'] }), [{ file: new Blob(['x'], { type: 'image/jpeg' }), name: 'a.jpg', alt: 'sea' }])
	expect(Object.fromEntries([...f].filter(([, v]) => typeof v === 'string'))).toMatchObject({ type: 'reply', post: 'p1', answers: 'w1', member: 'u1', copiesFor: 'u1', copy: 'mastodon', tried: '1', was: 'n0', 'p0.alt': 'sea', pictures: '1' })
	expect(f.get('copies')).toBe(f.get('id'))
	expect((f.get('p0.file') as File).name).toBe('a.jpg')
})

test('no pictures go with a type that takes none, and none with an answer to an event', () => {
	const p = [{ file: new Blob(['x']), name: 'a', alt: '' }]
	expect(formOf(d({ type: 'bookmark' }), p).has('pictures')).toBe(false)
	const looked = { kind: 'card', card: { event: { start: '2027-01-23', end: null, place: null } } } as never
	expect(formOf(d({ type: 'reply', goes: 'yes', about: { url: 'https://a.example/', looked } }), p).has('pictures')).toBe(false)
	expect(formOf(d({ type: 'photo', goes: 'yes' }), p).has('pictures')).toBe(true) // chosen under RSVP, then another type
})

test('an event has the clock it was written on', () => {
	expect(formOf(d({ type: 'event', when: { ...noWhen(), day: '2027-01-23', time: '10:00' }, zone: '+05:30' }), []).get('zone')).toBe('+05:30')
})

test.each([
	[null, 'waiting', 'stop'], [{ status: 503, said: null }, 'waiting', 'stop'], [{ status: 429, said: { error: 'x' } }, 'waiting', 'stop'],
	[{ status: 401, said: { error: 'x', code: 'login' } }, 'waiting', 'stop'], [{ status: 409, said: { error: 'x', code: 'other' } }, 'waiting', 'stop'],
	[{ status: 500, said: null }, 'waiting', 'go'], [{ status: 409, said: { error: 'no room', code: 'full' } }, 'waiting', 'go'],
	[{ status: 404, said: { error: 'gone' } }, 'refused', 'go'], [{ status: 413, said: null }, 'refused', 'go'],
	[{ status: 409, said: { error: 'had', code: 'had', link: '/post/p' } }, 'refused', 'go'],
	[{ status: 409, said: { error: 'c', code: 'changed', link: '/post/p' } }, 'open', 'go'], [{ status: 409, said: { error: 'r', code: 'response' } }, 'open', 'go']
] as const)('what an answer means: %j', (answer, state, round) => {
	const got = settle({ ...d({ about: { post: 'p1', answers: 'w' } }), state: 'waiting', was: ['n'] }, answer as never)
	expect([got.draft?.state, got.round]).toEqual([state, round])
	const code = answer?.said && 'code' in answer.said && answer.said.code
	if (code === 'changed') expect(got.draft).toMatchObject({ was: [], why: 'c', link: '/post/p' })
	if (code === 'had') expect(got.draft).toMatchObject({ why: 'had', link: '/post/p' })
	if (code === 'full') expect(got.draft!.why).toBe('no room')
	expect(!!got.draft?.why, 'no reason where there was no answer').toBe(!!answer && ![429, 503].includes(answer.status))
	if (code === 'login') expect(got.draft!.why).toBe('You are no longer logged in. It goes out when you log in again.')
	if (code === 'other') expect(got.draft!.why).toContain('another account')
	if (answer?.status === 500) expect(got.draft!.why).toBe('Something went wrong on the server. RSC tries again.')
	if (code === 'response') expect(got.draft!.about).toEqual({ post: 'p1' })
})
test('published: the draft goes', () =>
	expect(settle(d(), { status: 200, said: { ok: true, id: 'p', held: false, location: '/post/p' } })).toEqual({ draft: null, round: 'go' }))

test('a guest’s text goes to who logs in, but does not go out under that name by itself', () =>
	expect(adopted({ ...newDraft(''), state: 'waiting' }, 'u1')).toMatchObject({ member: 'u1', state: 'open' }))

test('the drafts of before: New, a reply, a quote, a share', () => {
	expect(fromOld('compose', { content: 'a', title: 't', day: '2027-01-23' }, 'u1')).toMatchObject({ type: 'event', title: 't', when: { day: '2027-01-23' } })
	expect(fromOld('compose', { day: '2027-01-23', time: '10:00' }, 'u1')).toMatchObject({ type: 'event', zone: zoneAt('2027-01-23', '10:00'), endZone: '' })
	expect(fromOld('compose', { content: 'a', title: 't' }, 'u1')).toMatchObject({ type: 'article' })
	expect(fromOld('reply:p1', { content: 'a' }, 'u1')).toMatchObject({ type: 'reply', about: { post: 'p1' } })
	expect(fromOld('quote:p1', { content: 'a' }, 'u1')).toMatchObject({ type: 'quote', about: { post: 'p1' } })
	expect(fromOld('reply-page', { content: 'a' }, 'u1')).toMatchObject({ type: 'reply', content: 'a', about: {} })
	expect(fromOld('share:https://a.example/', { content: 'a' }, 'u1')).toMatchObject({ type: 'bookmark', about: { url: 'https://a.example/' } })
	expect(fromOld('share:words', { content: 'words' }, 'u1')).toMatchObject({ type: 'note' })
	expect(fromOld('compose', { content: ' ' }, 'u1')).toBeNull()
})

test('what stands in the field once the scripts run: typed early, then refused, then the draft', () => {
	expect(restoredText('', 'draft')).toBe('draft')
	expect(restoredText('refused', 'draft', 'refused')).toBe('refused')
	expect(restoredText('refused and more', 'draft', 'refused')).toBe('refused and more')
	expect(restoredText('typed', 'draft')).toBe('draft\n\ntyped') // neither is lost
	expect(restoredText('draft', 'draft')).toBe('draft') // the browser filled the field again
	expect(restoredText('my draft, longer', 'draft')).toBe('my draft, longer')
	expect(restoredText('typed', '')).toBe('typed')
	expect(restoredText('', '')).toBe('')
})
test('a draft comes in place of what was only shared', () => {
	expect(restoredText('First', '', undefined, 'First')).toBe('First')
	expect(restoredText('First', 'Fir, shorter', undefined, 'First')).toBe('Fir, shorter')
	expect(restoredText('First typed early', 'Fir, shorter', undefined, 'First')).toBe('Fir, shorter\n\nFirst typed early')
})

test('a page saves over what another tab did: words under a number that was sent get a new one', () => {
	const mine = d(), same = following(mine, mine)
	expect(same).toBe(mine)
	const sent = following({ ...mine, content: 'more' }, { ...mine, tried: 5 })
	expect(sent).toMatchObject({ content: 'more', was: [mine.number], tried: 0 })
	expect(sent.number).not.toBe(mine.number)
	// The next letter still comes with the first number.
	expect(following({ ...mine, content: 'more!' }, sent)).toMatchObject({ content: 'more!', number: sent.number, was: [mine.number], tried: 0 })
	expect(following({ ...mine, content: 'more!' }, { ...sent, tried: 7 }).was).toEqual([mine.number, sent.number])
	expect(following({ ...mine, tried: 5 }, { ...mine, tried: 5 }).number).toBe(mine.number) // nothing was changed
	expect(following(mine, undefined)).toBe(mine)
	expect(following(mine, undefined, mine.number).was).toEqual([mine.number]) // published by another tab, perhaps
})

test('two tabs changed one that was tried, each under its own number: each learns the other’s', () => {
	const a = d({ number: 'a', was: ['n'], tried: 5, written: 1 }), b = d({ number: 'b', was: ['n'], written: 2 })
	expect(following(b, a)).toMatchObject({ number: 'b', was: ['n', 'a'] })
	expect(following(b, { ...a, number: 'a2', was: ['n', 'a'], tried: 0 }).was).toEqual(['n', 'a']) // a2 was never sent
	expect(published(a)(b)).toMatchObject({ number: 'b', was: ['n', 'a'] })
	expect(following(b, undefined, 'a').was).toEqual(['n', 'b', 'a'])
	expect(following({ ...b, tried: 5 }, undefined, 'a')).toMatchObject({ number: 'b', was: ['n', 'a'] })
})

test('published: it goes, unless there are other words by now', () => {
	const sent = d({ state: 'waiting', tried: 5, written: 1 }), gone = published(sent)
	expect([gone(sent), gone(undefined)]).toEqual([null, null])
	expect(gone({ ...sent, member: 'u2', state: 'open' })).toBeNull() // adopted, the same words
	const more = gone({ ...sent, content: 'more', written: 2 })!
	expect(more).toMatchObject({ content: 'more', state: 'open', tried: 0, was: [sent.number] })
	expect(more.number).not.toBe(sent.number)
	const other = { ...sent, number: 'n2', was: [sent.number], written: 2 }
	expect(gone(other)).toBe(other)
})

test('what is kept in memory is a copy, and goes with its pictures', async () => {
	const store = memory(), one = d(), picture = { file: new Blob(['x']), name: 'a', alt: '' }
	const pictures = async () => {
		let n = 0
		await store.change(one.id, (d, all) => ((n = all.length), d))
		return n
	}
	await store.put(one, [picture])
	;(await store.get(one.id))!.about.post = 'p'
	expect((await store.get(one.id))!.about).toEqual({})
	await store.put({ ...one, content: 'more' })
	expect(await pictures()).toBe(1)
	expect(await store.change('none', (d) => d, [picture])).toBeUndefined()
	await store.remove(one.id)
	expect([await store.all(), await store.get(one.id), await pictures()]).toEqual([[], undefined, 0])
})

test('what the server would refuse is said before sending', () => {
	const at = (type: Draft['type'], content = '', goes: Draft['goes'] = '', event = false, pictures = 0) => lacks({ type, title: 'x', content, goes, event, pictures })
	expect([at('photo'), at('photo', '', '', false, 1), at('rsvp'), at('rsvp', '', 'yes'), at('like'), at('note', ' ')]).toEqual(['Add a picture first.', '', 'Choose an answer.', '', '', 'Write something first.'])
	expect([at('reply', '', 'yes', true), at('reply', '', 'yes'), at('reply', '', '', true)]).toEqual(['', 'Write something first.', 'Choose an answer or write something.'])
})

test('a page that stays says what the answer says', () => {
	const sent = (held: boolean, location: string) => marksOf({ ok: true, id: 'p', held, location })
	expect([sent(false, '/post/p'), sent(true, '/?held=1'), sent(false, '/post/p?missed=site&missed=bluesky')]).toEqual(['', '?held=1', '?missed=site&missed=bluesky'])
})

test('a draft of before that was on its way is not kept: it is out', () =>
	expect([fromOld('reply-page', { content: 'a', sent: '1' }, 'u1'), fromOld('reply-page', { content: 'a' }, 'u1')?.content]).toEqual([null, 'a']))

test('a like goes to the own website only, whatever list the draft has', () => {
	const copies = (over: Partial<Draft>) => formOf(d({ copies: ['site', 'mastodon'], ...over }), []).getAll('copy')
	expect([copies({}), copies({ type: 'quote', about: { post: 'p' } }), copies({ type: 'reply', about: { post: 'p' } })]).toEqual(Array(3).fill(['site', 'mastodon']))
	expect([copies({ type: 'like', about: { post: 'p' } }), copies({ type: 'rsvp', about: { post: 'p' }, goes: 'yes' })]).toEqual([['site'], ['site']])
})
