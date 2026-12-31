import { expect, test, vi } from 'vitest'
import { actions, load } from './settings/networks/+page.server.ts'
import { GET as mastodonBack } from './connect/mastodon/[server]/+server.ts'
import { GET as blueskyBack } from './connect/bluesky/+server.ts'
import { GET as siteBack } from './connect/site/[server]/+server.ts'
import { GET as client } from './bluesky-client.json/+server.ts'

const KEY = 'k'.repeat(43)
const MEMBER = { user: { id: 'u1' }, isAnonymous: false }
const NONE = { available: true, open: [], networks: [{ network: 'mastodon', here: null, elsewhere: null }, { network: 'bluesky', here: null, elsewhere: null }] }
function event(o: { url?: string; fields?: Record<string, string>; answer?: () => Response; me?: object | null; jar?: Record<string, string>; params?: object } = {}) {
	const jar = o.jar ?? { 'rsc.session_token': 's', 'rsc.unlock': KEY }
	return {
		fetch: vi.fn(async (..._: unknown[]) => o.answer?.() ?? Response.json(NONE)),
		cookies: { getAll: () => Object.entries(jar).map(([name, value]) => ({ name, value })), get: (n: string) => jar[n], set: vi.fn(), delete: vi.fn() },
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(o.fields ?? {}) }),
		url: new URL(o.url ?? 'http://x/settings/networks'), params: o.params ?? {}, parent: async () => ({ me: o.me === undefined ? MEMBER : o.me })
	}
}
type E = ReturnType<typeof event>
const sent = (e: E, n = 0) => {
	const [url, init] = e.fetch.mock.calls[n] as [string, RequestInit]
	return { path: new URL(url).pathname, method: init?.method, unlock: new Headers(init?.headers).get('x-rsc-unlock'), body: init?.body ? JSON.parse(String(init.body)) : undefined }
}
const goes = (p: unknown) => Promise.resolve(p).then(() => null, (e) => e.location ?? Promise.reject(e))
const at = async (o: Parameters<typeof event>[0]) => (await load(event(o) as never)) as Record<string, any>

test('settings: guests and waiting people are told why, and core is not asked', async () => {
	expect(await goes(load(event({ me: null }) as never))).toBe('/login')
	for (const [me, who] of [[{ isAnonymous: true }, 'guest'], [{ isAnonymous: false, isWaiting: true }, 'waiting']] as const) {
		const e = event({ me })
		expect(await load(e as never)).toEqual({ who })
		expect(e.fetch).not.toHaveBeenCalled()
	}
})

test('settings: the connections are asked for with the key of this browser, which is never in the data', async () => {
	const e = event()
	const out = await load(e as never)
	expect(sent(e)).toMatchObject({ path: '/me/networks', unlock: KEY })
	expect(out).toMatchObject({ who: 'member', available: true, networks: NONE.networks, open: [] })
	expect(JSON.stringify(out)).not.toContain(KEY)
	await expect(load(event({ answer: () => new Response('', { status: 500 }) }) as never)).rejects.toMatchObject({ status: 503 })
})

test('settings: what came of it is said only when it is so; an address that anybody can write says nothing else', async () => {
	const here = () => Response.json({ ...NONE, networks: [{ network: 'mastodon', here: { address: 'ann@garden.example', ticked: false }, elsewhere: null }, NONE.networks[1]] })
	expect((await at({ url: 'http://x/settings/networks?connected=mastodon', answer: here })).done).toBe('Connected to Mastodon as @ann@garden.example.')
	expect((await at({ url: 'http://x/settings/networks?connected=mastodon' })).done).toBeNull()
	expect((await at({ url: 'http://x/settings/networks?disconnected=mastodon', answer: here })).done).toBeNull()
	expect((await at({ url: 'http://x/settings/networks?disconnected=bluesky' })).done).toBe('Disconnected from Bluesky.')
	expect((await at({ url: 'http://x/settings/networks?network=bluesky&problem=expired' })).problem).toEqual({ network: 'bluesky', text: expect.stringContaining('took too long') })
	expect((await at({ url: 'http://x/settings/networks?network=evil&problem=expired' })).problem).toBeNull()
	expect((await at({ url: 'http://x/settings/networks?network=mastodon&problem=constructor' })).problem.text).toBe('That did not work. Try again later.')
})

test('connect: goes to the network, with the state and the key only in cookies', async () => {
	for (const [network, typed, body] of [['mastodon', ' @ann@garden.example ', { server: 'garden.example' }], ['mastodon', 'https://garden.example/@ann', { server: 'https://garden.example/@ann' }], ['bluesky', 'ann.example', { handle: 'ann.example' }]] as const) {
		const e = event({ fields: { network, address: typed }, answer: () => Response.json({ url: 'https://there.example/authorize?x=1', state: 'st' }), jar: { 'rsc.session_token': 's' } })
		expect(await goes(actions.connect(e as never))).toBe('https://there.example/authorize?x=1')
		expect(sent(e)).toMatchObject({ path: `/me/networks/${network}/start`, method: 'POST', body })
		expect(e.cookies.set).toHaveBeenCalledWith('rsc.connect', 'st', { path: `/connect/${network}`, httpOnly: true, sameSite: 'lax', maxAge: 600 })
		expect(e.cookies.set).toHaveBeenCalledWith('rsc.unlock', expect.stringMatching(/^[\w-]{43}$/), expect.objectContaining({ httpOnly: true }))
	}
})

test('connect: a refusal is said in words, beside what was typed, and leaves no cookie', async () => {
	const e = event({ fields: { network: 'mastodon', address: 'x' }, answer: () => Response.json({ error: 'no-mastodon' }, { status: 400 }), jar: { 'rsc.session_token': 's' } })
	expect(await actions.connect(e as never)).toMatchObject({ status: 400, data: { network: 'mastodon', typed: 'x', problem: expect.stringContaining('no Mastodon server') } })
	expect(e.cookies.set).not.toHaveBeenCalled()
	const many = event({ fields: { network: 'bluesky', address: 'x' }, answer: () => Response.json({ error: 'too-many' }, { status: 429 }) })
	expect(await actions.connect(many as never)).toMatchObject({ status: 429, data: { problem: expect.stringContaining('hour') } })
	expect(await actions.connect(event({ fields: { network: 'other', address: 'x' } }) as never)).toMatchObject({ status: 400 })
	expect(await goes(actions.connect(event({ fields: { network: 'bluesky', address: 'x' }, answer: () => Response.json({}, { status: 401 }) }) as never))).toBe('/login')
})

const M = 'http://x/connect/mastodon/abc'
test('back from Mastodon: only with the state this browser began with, used once', async () => {
	const jar = { 'rsc.session_token': 's', 'rsc.unlock': KEY, 'rsc.connect': 'st' }
	const back = (o: object) => event({ url: `${M}?code=c0de&state=st`, params: { server: 'abc' }, jar, answer: () => Response.json({ address: 'ann@garden.example' }), ...o })
	const ok = back({})
	expect(await goes(mastodonBack(ok as never))).toBe('/settings/networks?connected=mastodon')
	expect(sent(ok)).toMatchObject({ path: '/me/networks/mastodon/finish', unlock: KEY, body: { server: 'abc', state: 'st', returned: 'st', code: 'c0de' } })
	expect(ok.cookies.delete).toHaveBeenCalledWith('rsc.connect', { path: '/connect/mastodon' })
	for (const o of [{ url: `${M}?code=c0de&state=other` }, { jar: { 'rsc.session_token': 's', 'rsc.unlock': KEY } }]) {
		const bad = back(o)
		expect(await goes(mastodonBack(bad as never))).toBe('/settings/networks?network=mastodon&problem=expired')
		expect(bad.fetch).not.toHaveBeenCalled()
	}
	const no = back({ url: `${M}?error=access_denied&state=st`, answer: () => Response.json({ error: 'refused' }, { status: 400 }) })
	expect(await goes(mastodonBack(no as never))).toBe('/settings/networks?network=mastodon&problem=refused')
	expect(sent(no).body).not.toHaveProperty('code')
})

test('back from Bluesky: the whole answer goes to core with the state of this browser', async () => {
	const jar = { 'rsc.session_token': 's', 'rsc.unlock': KEY, 'rsc.connect': 'st' }
	const e = event({ url: 'http://x/connect/bluesky?iss=https%3A%2F%2Fb.example&state=theirs&code=c0de', jar, answer: () => Response.json({ address: 'ann.example' }) })
	expect(await goes(blueskyBack(e as never))).toBe('/settings/networks?connected=bluesky')
	expect(sent(e)).toMatchObject({ path: '/me/networks/bluesky/finish', unlock: KEY, body: { params: 'iss=https%3A%2F%2Fb.example&state=theirs&code=c0de', state: 'st' } })
	const none = event({ url: 'http://x/connect/bluesky?code=c0de', jar: { 'rsc.session_token': 's' } })
	expect(await goes(blueskyBack(none as never))).toBe('/settings/networks?network=bluesky&problem=expired')
	expect(none.fetch).not.toHaveBeenCalled()
})

test('back: whatever fails, the code is in no log and no address', async () => {
	const said = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log')]
	const jar = { 'rsc.session_token': 's', 'rsc.connect': 'st' }
	const go = (answer: () => Response) => goes(mastodonBack(event({ url: `${M}?code=c0de&state=st`, params: { server: 'abc' }, jar, answer }) as never))
	expect(await go(() => { throw new TypeError('fetch failed c0de') })).toBe('/settings/networks?network=mastodon&problem=failed')
	expect(await go(() => new Response('oops c0de', { status: 502 }))).toBe('/settings/networks?network=mastodon&problem=failed')
	expect(await go(() => Response.json({}, { status: 401 }))).toBe('/login')
	expect(await go(() => Response.json({ error: 'registration required' }, { status: 403 }))).toBe('/settings/networks')
	for (const spy of said) expect(spy).not.toHaveBeenCalled()
})

test('disconnect asks core with the key, so that the access can be given back', async () => {
	const e = event({ fields: { network: 'mastodon' }, answer: () => Response.json({ ok: true }) })
	expect(await goes(actions.disconnect(e as never))).toBe('/settings/networks?disconnected=mastodon')
	expect(sent(e)).toMatchObject({ path: '/me/networks/mastodon', method: 'DELETE', unlock: KEY })
	expect(await actions.disconnect(event({ fields: { network: 'mastodon' }, answer: () => new Response('', { status: 500 }) }) as never)).toMatchObject({ status: 500, data: { network: 'mastodon', problem: 'That did not work. Try again later.' } })
})

test('a copy: again, delete, forget, and what core answers in words', async () => {
	const act = async (what: string, answer: () => Response) => {
		const e = event({ fields: { id: 'a/b', network: 'mastodon', do: what }, answer })
		return { out: (await actions.copy(e as never)) as { copy?: string; status?: number; data?: { error: string } }, e }
	}
	const { out, e } = await act('again', () => Response.json({ ok: true }))
	expect(out.copy).toContain('Mastodon')
	expect(sent(e)).toMatchObject({ path: '/me/copies/a%2Fb/mastodon', method: 'POST', unlock: KEY, body: { do: 'again' } })
	expect((await act('delete', () => Response.json({ ok: true }))).out.copy).toBe('Deleted on Mastodon.')
	expect((await act('forget', () => Response.json({ ok: true }))).out.copy).toBe('Taken off the list.')
	for (const [code, status] of [['not-connected', 409], ['nothing-to-do', 409], ['still-there', 409], ['unknown copy', 404]] as const) {
		const { status: got, data } = (await act('delete', () => Response.json({ error: code }, { status }))).out
		expect(got).toBe(status)
		expect(data!.error).not.toContain(code)
	}
	expect((await act('again', () => Response.json({ error: 'You did that 300 times.' }, { status: 429 }))).out.data!.error).toBe('You did that 300 times.')
})

test('/bluesky-client.json is what core says', async () => {
	const ok = event({ answer: () => Response.json({ client_id: 'https://rsc.test/bluesky-client.json' }) })
	expect(await ((await client(ok as never)) as Response).json()).toEqual({ client_id: 'https://rsc.test/bluesky-client.json' })
	expect(new URL(String(ok.fetch.mock.calls[0][0])).pathname).toBe('/bluesky-client.json')
	expect(((await client(event({ answer: () => new Response('', { status: 404 }) }) as never)) as Response).status).toBe(404)
})

test('devices: a code with something to scan, typed on the other one, and removing one', async () => {
	const code = event({ answer: () => Response.json({ code: 'ABCD2345', until: 'x' }) })
	expect(await actions.code(code as never)).toMatchObject({ code: 'ABCD2345', link: 'http://x/settings/networks#add=ABCD2345', qr: { size: 29 } })
	expect(sent(code)).toMatchObject({ path: '/me/networks/devices/code', method: 'POST', unlock: KEY })
	// The new device has no key yet: it gets one with this.
	const add = event({ fields: { code: ' abcd-2345 ' }, jar: { 'rsc.session_token': 's' }, answer: () => Response.json({ ok: true }) })
	add.cookies.set.mockImplementation((n: string, v: string) => { add.cookies.getAll = () => [{ name: n, value: v }] })
	expect(await goes(actions.add(add as never))).toBe('/settings/networks?added')
	expect(sent(add)).toMatchObject({ path: '/me/networks/devices', body: { code: 'abcd-2345' }, unlock: expect.stringMatching(/^[\w-]{43}$/) })
	const wrong = event({ fields: { code: 'x' }, answer: () => Response.json({ error: 'code' }, { status: 400 }) })
	expect(await actions.add(wrong as never)).toMatchObject({ status: 400, data: { deviceError: expect.stringContaining('does not know that code') } })
	const gone = event({ fields: { id: 'a/../b' }, answer: () => Response.json({ ok: true }) })
	expect(await actions.remove(gone as never)).toEqual({ removed: true })
	expect(sent(gone)).toMatchObject({ path: '/me/networks/devices/a%2F..%2Fb', method: 'DELETE' })
	expect(await goes(actions.code(event({ answer: () => new Response('{}', { status: 401 }) }) as never))).toBe('/login')
})

test('the own website: there with its address, back with the state of this browser and the name of the server', async () => {
	const go = event({ fields: { network: 'site', address: ' ann.example ' }, answer: () => Response.json({ url: 'https://ann.example/auth?x', state: 'st' }) })
	expect(await goes(actions.connect(go as never))).toBe('https://ann.example/auth?x')
	expect(sent(go)).toMatchObject({ path: '/me/networks/site/start', body: { website: 'ann.example' } })
	expect(go.cookies.set).toHaveBeenCalledWith('rsc.connect', 'st', expect.objectContaining({ path: '/connect/site', httpOnly: true }))
	const back = (state: string) => event({ url: `http://x/connect/site/abc?code=c0de&state=${state}&iss=https%3A%2F%2Fann.example`, params: { server: 'abc' }, jar: { 'rsc.session_token': 's', 'rsc.unlock': KEY, 'rsc.connect': 'st' }, answer: () => Response.json({ address: 'ann.example' }) })
	const ok = back('st')
	expect(await goes(siteBack(ok as never))).toBe('/settings/networks?connected=site')
	expect(sent(ok)).toMatchObject({ path: '/me/networks/site/finish', unlock: KEY, body: { server: 'abc', state: 'st', returned: 'st', code: 'c0de', iss: 'https://ann.example' } })
	const other = back('theirs')
	expect(await goes(siteBack(other as never))).toBe('/settings/networks?network=site&problem=expired')
	expect(other.fetch).not.toHaveBeenCalled()
})
