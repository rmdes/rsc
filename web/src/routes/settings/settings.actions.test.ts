import { test, expect, vi } from 'vitest'
import { load, actions } from './+page.server.ts'

type Answer = { status?: number; body?: unknown }
const json = ({ status = 200, body = {} }: Answer) => new Response(JSON.stringify(body), { status })

// Core, one answer per "METHOD /path"; anything else fails the test's expectations by 500.
function core(answers: Record<string, Answer>) {
	return vi.fn(async (url: string, init?: RequestInit) => json(answers[`${init?.method ?? 'GET'} ${new URL(url).pathname}`] ?? { status: 500, body: { error: 'unexpected call' } }))
}
const calls = (fetch: ReturnType<typeof core>) =>
	fetch.mock.calls.map(([url, init]) => ({ call: `${init?.method ?? 'GET'} ${new URL(url).pathname}`, body: init?.body ? JSON.parse(String(init.body)) : undefined }))
const event = (fields: Record<string, string>, fetch: unknown) => ({
	request: new Request('http://x/settings', { method: 'POST', body: new URLSearchParams(fields) }),
	fetch,
	url: new URL('http://x/settings'),
	cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
})

const typed = { displayName: 'Ann Example', bio: 'Line one\r\nLine two', role: 'Baker', pronouns: 'she/her', place: 'Ghent', links: 'https://ann.example/\r\n\r\n  https://b.example/ann  ', pictureUrl: '', website: '' }
const me = { body: { user: { displayName: 'Ann Example', handle: 'ann' }, isAnonymous: false } }
const ok = { 'PUT /me/profile': { body: { profile: {} } }, 'GET /me': me, 'PATCH /me': { body: { user: {} } } }
const loadEvent = (who: unknown, fetch: unknown) => ({ ...event({}, fetch), url: new URL('http://x/settings?saved'), parent: async () => ({ me: who }) })

test('save: the whole profile, one link per line, no picture field when nothing was typed, and no rename for the same name', async () => {
	const fetch = core(ok)
	await expect(actions.saveProfile(event(typed, fetch) as never)).rejects.toMatchObject({ status: 303, location: '/settings?saved' })
	expect(calls(fetch)).toEqual([
		{ call: 'PUT /me/profile', body: { bio: typed.bio, role: 'Baker', pronouns: 'she/her', place: 'Ghent', links: ['https://ann.example/', 'https://b.example/ann'] } },
		{ call: 'GET /me', body: undefined }
	])
})

test('save: a typed picture address is sent; the tick box sends null and wins', async () => {
	for (const [fields, pictureUrl] of [
		[{ pictureUrl: ' https://ann.example/me.jpg ' }, 'https://ann.example/me.jpg'],
		[{ removePicture: 'on' }, null],
		[{ removePicture: 'on', pictureUrl: 'https://ann.example/me.jpg' }, null]
	] as const) {
		const fetch = core(ok)
		await expect(actions.saveProfile(event({ ...typed, ...fields }, fetch) as never)).rejects.toMatchObject({ status: 303 })
		expect(calls(fetch)[0].body.pictureUrl).toBe(pictureUrl)
	}
})

test('save: a changed name goes after the profile', async () => {
	const fetch = core(ok)
	await expect(actions.saveProfile(event({ ...typed, displayName: ' Ann B ' }, fetch) as never)).rejects.toMatchObject({ status: 303 })
	expect(calls(fetch).map((c) => c.call)).toEqual(['PUT /me/profile', 'GET /me', 'PATCH /me'])
	expect(calls(fetch)[2].body).toEqual({ displayName: 'Ann B' })
})

test('save: a refused name says the profile is saved, and does not ask for the picture again', async () => {
	const fetch = core({ ...ok, 'PATCH /me': { status: 429, body: { error: 'too many name changes; try again in an hour' } } })
	const out = await actions.saveProfile(event({ ...typed, displayName: 'Ann B', pictureUrl: 'https://ann.example/me.jpg' }, fetch) as never)
	expect(out).toMatchObject({ status: 429, data: { error: 'Profile saved. Name not changed: too many name changes; try again in an hour', field: 'displayName', values: { displayName: 'Ann B', role: 'Baker', pictureUrl: '' } } })
})

test('save: a refusal keeps everything typed, names the field, and leaves the name alone', async () => {
	const fetch = core({ ...ok, 'PUT /me/profile': { status: 400, body: { error: 'that picture could not be read', field: 'pictureUrl' } } })
	const values = { ...typed, displayName: 'Ann B', pictureUrl: 'https://ann.example/me.jpg' }
	const { website: _, ...kept } = values
	expect(await actions.saveProfile(event(values, fetch) as never)).toMatchObject({ status: 400, data: { error: 'that picture could not be read', field: 'pictureUrl', values: kept } })
	expect(calls(fetch)).toHaveLength(1)
})

test('save: a second save at the same time shows what core says; core down is said plainly', async () => {
	const busy = core({ 'PUT /me/profile': { status: 429, body: { error: 'your last save or import is still running; try again in a moment' } } })
	expect(await actions.saveProfile(event(typed, busy) as never)).toMatchObject({ status: 429, data: { error: 'your last save or import is still running; try again in a moment', values: { bio: typed.bio } } })
	const down = vi.fn(async () => { throw new TypeError('fetch failed') })
	const out = await actions.saveProfile(event(typed, down) as never)
	expect(out).toMatchObject({ status: 500, data: { values: { bio: typed.bio } } })
	expect((out as unknown as { data: { error: string } }).data.error).not.toContain('fetch failed')
})

const draft = { name: 'Ann of the Web', bio: 'From my page', role: '', pronouns: '', place: 'Bruges', links: ['https://ann.example/', 'https://c.example/'], pictureUrl: 'https://ann.example/p.jpg', picturePreview: 'data:image/jpeg;base64,AAAA' }

test('import: sends the address, stores nothing, and fills the form; what the page does not say stays as typed', async () => {
	const fetch = core({ 'POST /me/profile/import': { body: { draft, found: 'card' } } })
	const out = await actions.import(event({ ...typed, website: ' ann.example ', removePicture: 'on' }, fetch) as never)
	expect(calls(fetch)).toEqual([{ call: 'POST /me/profile/import', body: { url: 'ann.example' } }])
	expect(out).toEqual({
		draft: { from: 'ann.example', found: 'card', preview: 'data:image/jpeg;base64,AAAA' },
		values: { displayName: 'Ann of the Web', bio: 'From my page', role: 'Baker', pronouns: 'she/her', place: 'Bruges', links: 'https://ann.example/\nhttps://b.example/ann\nhttps://c.example/', pictureUrl: 'https://ann.example/p.jpg', removePicture: false, website: '', tried: '', importedPicture: 'https://ann.example/p.jpg' }
	})
})

test('import: a page with only links keeps the name, the texts and the picture choice', async () => {
	const fetch = core({ 'POST /me/profile/import': { body: { draft: { ...draft, name: '', bio: '', place: '', pictureUrl: null, picturePreview: null }, found: 'links' } } })
	expect(await actions.import(event({ ...typed, website: 'https://ann.example/', removePicture: 'on' }, fetch) as never)).toMatchObject({
		draft: { from: 'ann.example', found: 'links', preview: null },
		values: { displayName: 'Ann Example', bio: typed.bio, place: 'Ghent', pictureUrl: '', removePicture: true }
	})
})

test('import: a failure keeps the address and everything typed; no address asks core nothing', async () => {
	const error = 'No h-card found on that page. You can fill in the form.'
	const fetch = core({ 'POST /me/profile/import': { status: 400, body: { error } } })
	expect(await actions.import(event({ ...typed, website: 'ann.example' }, fetch) as never)).toMatchObject({ status: 400, data: { error, field: 'website', values: { website: 'ann.example', tried: 'ann.example', bio: typed.bio, links: typed.links } } })
	const none = core({})
	expect(await actions.import(event(typed, none) as never)).toMatchObject({ status: 400, data: { field: 'website', values: { bio: typed.bio } } })
	expect(none).not.toHaveBeenCalled()
})

// What the page would send back: the fields of an answer, as its form carries them.
const again = (out: unknown): Record<string, string> => {
	const answer = out as { values?: object; data?: { values: object } }
	const { removePicture, ...values } = (answer.values ?? answer.data!.values) as Record<string, string> & { removePicture: unknown }
	return removePicture ? { ...values, removePicture: 'on' } : values
}

test('Enter without JavaScript: a newly typed website imports; after an import, failed or not, Enter saves', async () => {
	for (const [answer, ending] of [
		[{ status: 400, body: { error: 'no' } }, 'failed'],
		[{ body: { draft, found: 'card' } }, 'worked']
	] as const) {
		const imports = core({ 'POST /me/profile/import': answer })
		const out = await actions.enter(event({ ...typed, website: 'ann.example' }, imports) as never)
		expect(calls(imports).map((c) => c.call), ending).toEqual(['POST /me/profile/import'])

		const saves = core(ok)
		await expect(actions.enter(event(again(out), saves) as never), ending).rejects.toMatchObject({ status: 303 })
		expect(calls(saves)[0].call, ending).toBe('PUT /me/profile')

		const next = core({ 'POST /me/profile/import': answer })
		await actions.enter(event({ ...again(out), website: 'other.example' }, next) as never)
		expect(calls(next)[0].body, ending).toEqual({ url: 'other.example' })
	}
})

test('a refused save remembers the import before it, so the next Enter still saves', async () => {
	const refuses = core({ 'PUT /me/profile': { status: 400, body: { error: 'bio too long', field: 'bio' } } })
	const memory = { website: 'ann.example', tried: 'ann.example', importedPicture: 'https://ann.example/p.jpg' }
	expect(await actions.enter(event({ ...typed, ...memory }, refuses) as never)).toMatchObject({ status: 400, data: { values: memory } })
})

test('import: links are added after the ones in the form, the same page only once', async () => {
	const links = ['http://www.ann.example', 'https://new.example/', 'https://b.example/ann/', 'https://ann.example/?a=1']
	const fetch = core({ 'POST /me/profile/import': { body: { draft: { ...draft, links }, found: 'card' } } })
	expect(await actions.import(event({ ...typed, links: 'https://b.example/ann\r\nnot a link\r\nhttps://ann.example/', website: 'ann.example' }, fetch) as never)).toMatchObject({
		values: { links: 'https://b.example/ann\nnot a link\nhttps://ann.example/\nhttps://new.example/\nhttps://ann.example/?a=1' }
	})
})

test('import: a page without a picture keeps an address the person typed, not one from an earlier import', async () => {
	const bare = { ...draft, pictureUrl: null, picturePreview: null }
	for (const [importedPicture, pictureUrl] of [['', 'https://ann.example/p.jpg'], ['https://ann.example/p.jpg', '']]) {
		const fetch = core({ 'POST /me/profile/import': { body: { draft: bare, found: 'card' } } })
		expect(await actions.import(event({ ...typed, website: 'other.example', pictureUrl: 'https://ann.example/p.jpg', importedPicture }, fetch) as never)).toMatchObject({ values: { pictureUrl, importedPicture: '' } })
	}
})

test('save: a field the form did not send is left out, for core to refuse, and the name is not touched', async () => {
	const fetch = core(ok)
	await expect(actions.saveProfile(event({ bio: 'b' }, fetch) as never)).rejects.toMatchObject({ status: 303 })
	expect(calls(fetch)).toEqual([{ call: 'PUT /me/profile', body: { bio: 'b' } }])
})

test('username: a refusal keeps what was typed', async () => {
	const fetch = core({ 'PATCH /me': { status: 409, body: { error: 'handle already taken' } } })
	expect(await actions.save(event({ handle: 'taken' }, fetch) as never)).toMatchObject({ status: 409, data: { field: 'handle', handle: 'taken' } })
	expect(calls(fetch)[0].body).toEqual({ handle: 'taken' })
})

test('load: registered people get their profile, guests are not asked about, and a failure is no crash', async () => {
	const profile = { bio: 'b', role: '', pronouns: '', place: '', links: [], avatar: null }
	expect(await load(loadEvent({ isAnonymous: false }, core({ 'GET /me/profile': { body: { profile, picture: null } } })) as never)).toMatchObject({ profile, picture: null, origin: 'http://x', saved: true })
	const guest = core({})
	expect(await load(loadEvent({ isAnonymous: true }, guest) as never)).toMatchObject({ profile: null })
	expect(guest).not.toHaveBeenCalled()
	expect(await load(loadEvent({ isAnonymous: false }, core({})) as never)).toMatchObject({ profile: null })
})

test('link cards: the box decides; a form without it changes nothing', async () => {
	for (const [fields, show] of [[{ switches: '1', linkCards: 'on' }, true], [{ switches: '1' }, false]] as const) {
		const fetch = core({ 'PUT /me/link-cards': { body: { ok: true } } })
		await expect(actions.linkCards(event(fields, fetch) as never)).rejects.toMatchObject({ status: 303, location: '/settings?saved=cards' })
		expect(calls(fetch)).toEqual([{ call: 'PUT /me/link-cards', body: { show } }])
	}
	const fetch = core({})
	expect(await actions.linkCards(event({}, fetch) as never)).toMatchObject({ status: 400 })
	expect(calls(fetch)).toEqual([])
	expect(await actions.linkCards(event({ switches: '1' }, core({ 'PUT /me/link-cards': { status: 403, body: { error: 'register first' } } })) as never)).toMatchObject({ status: 403, data: { error: 'register first' } })
})
