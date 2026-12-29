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
		values: { displayName: 'Ann of the Web', bio: 'From my page', role: 'Baker', pronouns: 'she/her', place: 'Bruges', links: 'https://ann.example/\nhttps://c.example/', pictureUrl: 'https://ann.example/p.jpg', removePicture: false }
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
	expect(await actions.import(event({ ...typed, website: 'ann.example' }, fetch) as never)).toMatchObject({ status: 400, data: { error, field: 'website', website: 'ann.example', values: { bio: typed.bio, links: typed.links } } })
	const none = core({})
	expect(await actions.import(event(typed, none) as never)).toMatchObject({ status: 400, data: { field: 'website', values: { bio: typed.bio } } })
	expect(none).not.toHaveBeenCalled()
})

test('Enter imports while a website is typed, and saves otherwise', async () => {
	const imports = core({ 'POST /me/profile/import': { body: { draft, found: 'card' } } })
	await actions.enter(event({ ...typed, website: 'ann.example' }, imports) as never)
	expect(calls(imports)[0].call).toBe('POST /me/profile/import')
	const saves = core(ok)
	await expect(actions.enter(event(typed, saves) as never)).rejects.toMatchObject({ status: 303 })
	expect(calls(saves)[0].call).toBe('PUT /me/profile')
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
