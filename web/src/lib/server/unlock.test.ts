import { expect, test, vi } from 'vitest'
import { cookieHeader, ensureSessionFetch, fetcher } from './session.ts'
import { ensureUnlock, withUnlock } from './unlock.ts'

const KEY = 'k'.repeat(43)
const jar = (all: Record<string, string>) => ({ getAll: () => Object.entries(all).map(([name, value]) => ({ name, value })), set: vi.fn(), delete: vi.fn() })
const event = (all: Record<string, string>) => {
	const fetch = vi.fn(async (..._: unknown[]) => Response.json({}))
	return { fetch, cookies: jar(all), url: new URL('https://rsc.test/'), getClientAddress: () => '203.0.113.1' }
}
const sent = (e: ReturnType<typeof event>, n = 0) => new Headers((e.fetch.mock.calls[n][1] as RequestInit).headers)

test('the unlock cookie is no cookie for core, on any ordinary request', async () => {
	expect(cookieHeader(jar({ a: '1', 'rsc.unlock': KEY }) as never)).toBe('a=1')
	expect(cookieHeader(jar({ 'rsc.unlock': KEY }) as never)).toBeNull()
	const e = event({ 'rsc.session_token': 's', 'rsc.unlock': KEY })
	await fetcher(e as never)('http://core/me')
	await (await ensureSessionFetch(e as never))('http://core/posts')
	expect(e.fetch.mock.calls.length).toBe(3)
	expect(JSON.stringify(e.fetch.mock.calls.map(([, i]) => [...new Headers((i as RequestInit).headers)]))).not.toContain(KEY)
})

test('where it is needed it goes in a header of its own, and its 400 days begin again', async () => {
	const e = event({ 'rsc.session_token': 's', 'rsc.unlock': KEY })
	await withUnlock(e as never, fetcher(e as never))('http://core/posts', { method: 'POST', headers: { 'content-type': 'application/json' } })
	const h = sent(e)
	expect([h.get('x-rsc-unlock'), h.get('cookie'), h.get('content-type'), h.get('origin')]).toEqual([KEY, 'rsc.session_token=s', 'application/json', 'https://rsc.test'])
	expect(e.cookies.set).toHaveBeenCalledWith('rsc.unlock', KEY, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 400 * 86400 })
})

test('without one, or with something else under its name, there is no header and no cookie is made', async () => {
	for (const all of [{}, { 'rsc.unlock': 'x' }] as Record<string, string>[]) {
		const e = event(all)
		await withUnlock(e as never, fetcher(e as never))('http://core/posts')
		expect(sent(e).has('x-rsc-unlock')).toBe(false)
		expect(e.cookies.set).not.toHaveBeenCalled()
	}
})

test('one is made at the first connection, 32 random bytes, and kept at the next', () => {
	const none = jar({})
	ensureUnlock(none as never)
	const [name, value, options] = none.set.mock.calls[0]
	expect([name, options]).toEqual(['rsc.unlock', { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 400 * 86400 }]) // Secure is SvelteKit's
	expect(Buffer.from(value, 'base64url')).toHaveLength(32)
	const other = jar({})
	ensureUnlock(other as never)
	expect(other.set.mock.calls[0][1]).not.toBe(value)
	const has = jar({ 'rsc.unlock': KEY })
	ensureUnlock(has as never)
	expect(has.set).toHaveBeenCalledWith('rsc.unlock', KEY, expect.anything())
})
