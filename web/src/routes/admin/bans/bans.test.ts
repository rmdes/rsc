import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions } from './+page.server.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
const { default: Page } = await import('./+page.svelte')

const event = (fields: Record<string, string>, fetch: ReturnType<typeof vi.fn>) => ({
	request: new Request('http://x/admin/bans', { method: 'POST', body: new URLSearchParams(fields) }),
	fetch,
	url: new URL('http://x/admin/bans'),
	cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
})
const sent = (fetch: ReturnType<typeof vi.fn>) => {
	const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
	return { path: new URL(url).pathname, method: init.method, body: JSON.parse(String(init.body)) }
}

test.each([
	['a@b.test', 'email'],
	['b.test', 'domain'],
	['@b.test', 'domain']
])('add: %s is sent as a ban on the %s', async (value, kind) => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ removedSignUps: 2, stillActive: ['@eve'] })))
	expect(await actions.add(event({ value, verb: 'ban' }, fetch) as never)).toEqual({ added: value, removedSignUps: 2, stillActive: ['@eve'] })
	expect(sent(fetch)).toEqual({ path: '/admin/bans', method: 'POST', body: { kind, value } })
})

test('a refusal from core reaches the page as a 400 with its text', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'an admin cannot be banned' }), { status: 409 }))
	expect(await actions.add(event({ value: 'boss@x.test', verb: 'ban' }, fetch) as never)).toMatchObject({ status: 400, data: { error: 'an admin cannot be banned' } })
	expect(await actions.lift(event({ kind: 'email', value: 'boss@x.test' }, fetch) as never)).toMatchObject({ status: 400, data: { error: 'an admin cannot be banned' } })
})

test('lift sends the ban exactly as listed', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true })))
	expect(await actions.lift(event({ kind: 'domain', value: 'b.test' }, fetch) as never)).toEqual({ lifted: 'b.test' })
	expect(sent(fetch)).toEqual({ path: '/admin/bans', method: 'DELETE', body: { kind: 'domain', value: 'b.test' } })
})

test('adding a ban says it deletes unverified sign-ups, and takes a second step even when Enter is pressed', async () => {
	const { body } = render(Page, { props: { data: { bans: [] }, form: null } } as never)
	expect(body).toContain('Matching sign-ups that were never verified are deleted.')
	const form = body.slice(body.indexOf('action="?/add"'), body.indexOf('</form>'))
	expect(form.slice(form.indexOf('class="confirm-gate'))).toContain('Confirm ban')
	// Browsers answer Enter with the first button that is not disabled, open gate or not.
	expect(form.match(/<button[^>]*>/)![0]).toMatch(/^(?!.*disabled).*value=""/)
	const fetch = vi.fn()
	expect(await actions.add(event({ value: 'b.test', verb: '' }, fetch) as never)).toMatchObject({ status: 400 })
	expect(fetch).not.toHaveBeenCalled()
})
