import { test, expect, vi } from 'vitest'
import { load as loginLoad, actions as loginActions } from './login/+page.server.ts'
import { load as pageLoad, actions as pageActions } from './settings/website/+page.server.ts'
import { GET as metadata } from './client-metadata.json/+server.ts'
import { websiteNote, siteLabel } from '#lib/website-login.ts'

const GO = 'https://ann.example/auth?state=s'
function event(over: { fields?: Record<string, string>; url?: string; session?: boolean; answer?: Response; me?: unknown } = {}) {
	const fetch = vi.fn(async (..._: unknown[]) => over.answer ?? Response.json({ url: GO }, { headers: { 'set-cookie': 'rsc.website_state=s; Max-Age=600' } }))
	const cookies = { getAll: () => (over.session ? [{ name: 'rsc.session_token', value: 't' }] : []), set: vi.fn(), delete: vi.fn() }
	const request = new Request('http://x/', { method: 'POST', body: new URLSearchParams(over.fields ?? {}) })
	return { fetch, cookies, request, url: new URL(over.url ?? 'http://x/'), getClientAddress: () => '203.0.113.1', parent: async () => ({ me: over.me ?? null }) }
}
const body = (e: ReturnType<typeof event>) => JSON.parse(String((e.fetch.mock.calls[0]![1] as RequestInit).body))

test('log in: sends the browser to the website, with the cookie that ties the two together', async () => {
	const e = event({ fields: { website: ' ann.example ' } })
	await expect(loginActions.website(e as never)).rejects.toMatchObject({ status: 303, location: GO })
	expect(body(e)).toEqual({ website: 'ann.example', add: false })
	expect(e.cookies.set).toHaveBeenCalledWith('rsc.website_state', 's', expect.objectContaining({ httpOnly: true, sameSite: 'lax' }))
	const headers = new Headers((e.fetch.mock.calls[0]![1] as RequestInit).headers)
	expect([headers.get('origin'), headers.get('x-forwarded-for')]).toEqual(['http://x', '203.0.113.1'])
})

test('log in: says what is wrong and keeps what was typed', async () => {
	const e = event({ fields: { website: 'ann.example' }, answer: Response.json({ code: 'no-login' }, { status: 400 }) })
	expect(await loginActions.website(e as never)).toMatchObject({ status: 400, data: { website: 'ann.example', websiteNote: { text: expect.stringContaining('ann.example'), indieKey: true } } })
	const many = event({ fields: { website: 'ann.example' }, answer: new Response('', { status: 429 }) })
	expect(await loginActions.website(many as never)).toMatchObject({ status: 429 })
	const back = (await loginLoad(event({ url: 'http://x/login?website=nobody&site=https%3A%2F%2Fann.example%2F' }) as never)) as { websiteNote: { text: string } }
	expect(back.websiteNote.text).toContain('No account here uses ann.example')
})

test('settings: members only', async () => {
	await expect(pageLoad(event() as never)).rejects.toMatchObject({ status: 303, location: '/login' })
	await expect(pageLoad(event({ session: true, me: { isAnonymous: true } }) as never)).rejects.toMatchObject({ location: '/login' })
})

test('settings: shows the website, an offer, or what went wrong', async () => {
	const at = (search: string, status: unknown) => pageLoad(event({ session: true, me: { isAnonymous: false }, url: `http://x/settings/website${search}`, answer: Response.json(status) }) as never)
	const website = { url: 'https://ann.example/', addedAt: '2026-12-30T00:00:00.000Z', usedAt: null }
	expect(await at('?website=added', { website, offer: null })).toEqual({ website: { ...website, label: 'ann.example' }, offer: null, added: true, note: null })
	// the words come from core's answer, not from the address bar
	expect(await at('?website=added', { website: null, offer: 'https://ann.example/' })).toEqual({ website: null, offer: 'ann.example', added: false, note: null })
	expect(await at('?website=taken&site=https%3A%2F%2Fann.example%2F', { website: null, offer: null })).toMatchObject({ note: { text: 'Another account here already uses ann.example.' } })
})

test('settings: add goes to the website, remove comes back', async () => {
	const add = event({ session: true, fields: { website: 'ann.example' } })
	await expect(pageActions.add(add as never)).rejects.toMatchObject({ location: GO })
	expect(body(add)).toEqual({ website: 'ann.example', add: true })
	await expect(pageActions.add(event({ fields: { website: 'a.example' }, answer: Response.json({ code: 'not-logged-in' }, { status: 401 }) }) as never)).rejects.toMatchObject({ location: '/login' })
	await expect(pageActions.remove(event({ session: true, answer: Response.json({ ok: true }) }) as never)).rejects.toMatchObject({ location: '/settings/website' })
})

test('every reason has a sentence; nothing from the address bar but a plain address', () => {
	for (const code of ['address', 'no-login', 'unreachable', 'refused', 'nobody', 'taken', 'has-one', 'expired', 'too-many']) expect(websiteNote(code, 'https://a.example/', false)!.text).not.toContain('did not work')
	expect(websiteNote('<b>', null, false)!.text).toBe('That did not work. Try again later.')
	expect(websiteNote('constructor', null, false)!.text).toBe('That did not work. Try again later.')
	for (const bad of ['Call 555 now', 'javascript:alert(1)', 'http://a.example/', `https://${'a'.repeat(200)}.example/`, null]) expect(siteLabel(bad)).toBe('your website')
	expect(siteLabel('https://a.example/~ann')).toBe('a.example/~ann')
})

test('RSC describes itself to login servers under the address it uses as its name', async () => {
	const res = await metadata(event({ url: 'https://rsc.test/client-metadata.json', answer: Response.json({ site: { name: 'River' } }) }) as never)
	expect(await res.json()).toMatchObject({ client_id: 'https://rsc.test/client-metadata.json', client_name: 'River', client_uri: 'https://rsc.test/', redirect_uris: ['https://rsc.test/api/auth/website/callback'] })
})
