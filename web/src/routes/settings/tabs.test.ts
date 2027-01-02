import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { createRawSnippet } from 'svelte'
const at = vi.hoisted(() => ({ page: { url: new URL('http://x/settings') } }))
vi.mock('$app/state', () => at)
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
const { default: Layout } = await import('./+layout.svelte')
const { default: Reading } = await import('./reading/+page.svelte')
const { default: Account } = await import('./account/+page.svelte')
const reading = await import('./reading/+page.server.ts')
const oldResponses = await import('../responses/+page.server.ts')
const formerName = await import('./responses/+page.server.ts')
const interactions = await import('./interactions/+page.server.ts')
const oldAccounts = await import('../accounts/+page.server.ts')

const me = { user: { id: 'u1', handle: 'ann', displayName: 'Ann' }, isAnonymous: false }
const tabs = (who: object | null) => render(Layout, { props: { data: { me: who }, children: createRawSnippet(() => ({ render: () => '<p>page</p>' })) } } as never).body

test('a tab for each subject, the open one marked, with the number of responses that wait', () => {
	at.page.url = new URL('http://x/settings/reading')
	const html = tabs({ ...me, waitingResponses: 2 })
	expect([...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1])).toEqual(['/settings', '/settings/account', '/settings/website', '/settings/reading', '/settings/moderation', '/settings/networks', '/settings/apps', '/settings/install'])
	expect(html.match(/aria-current="page"/g)).toHaveLength(1)
	expect(html).toMatch(/href="\/settings\/reading" aria-current="page"/)
	expect(html).toContain('Moderation (2)')
	expect(tabs({ ...me, isAnonymous: true })).not.toContain('<nav')
})

test('the addresses from before the tabs lead to them', () => {
	const go = (page: { load: unknown }, url: string) => (page.load as (e: unknown) => unknown)({ url: new URL(url) })
	for (const [page, path, status] of [[oldResponses, '/responses', 308], [formerName, '/settings/responses', 308], [interactions, '/settings/interactions', 307]] as const)
		expect(() => go(page, `http://x${path}?state=hidden`)).toThrow(expect.objectContaining({ status, location: '/settings/moderation?state=hidden' }))
	expect(() => go(oldAccounts, 'http://x/accounts')).toThrow(expect.objectContaining({ status: 308, location: '/settings/account' }))
})

test('link cards: the box shows the choice and decides; a form without it changes nothing', async () => {
	const load = (who: object | null) => (reading.load as unknown as (e: unknown) => Promise<{ linkCards: boolean; saved: boolean }>)({ parent: async () => ({ me: who }), url: new URL('http://x/settings/reading') })
	const box = async (over: object) => render(Reading, { props: { data: await load({ ...me, ...over }), form: null } } as never).body.match(/<input [^>]*name="linkCards"[^>]*>/)![0]
	expect(await box({})).toContain('checked')
	expect(await box({ linkCards: false })).not.toContain('checked')
	await expect(load({ ...me, isAnonymous: true })).rejects.toMatchObject({ location: '/settings' })
	await expect(load(null)).rejects.toMatchObject({ location: '/login' })
	const sent: unknown[] = []
	const save = (fields: Record<string, string>) => (reading.actions.default as unknown as (e: unknown) => Promise<unknown>)({
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), url: new URL('http://x/'), cookies: { getAll: () => [] },
		fetch: async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return Response.json({}) }
	})
	await expect(save({ switches: '1', linkCards: 'on' })).rejects.toMatchObject({ status: 303, location: '/settings/reading?saved' })
	await expect(save({ switches: '1' })).rejects.toMatchObject({ status: 303 })
	expect(await save({})).toMatchObject({ status: 400 })
	expect(sent.map((s) => Object.values(s as object)[0])).toEqual([true, false])
})

test('the account tab: the username with its error, then the accounts on this browser', () => {
	const accounts = [{ id: 'u1', email: 'a@x', handle: 'ann', displayName: 'Ann', avatar: null, active: true }]
	const show = (form: object | null) => render(Account, { props: { data: { me, accounts, saved: false }, form } } as never).body
	expect(show(null)).toMatch(/<input id="settings-handle"[^>]*value="ann"/)
	expect(show(null).indexOf('settings-handle')).toBeLessThan(show(null).indexOf('Accounts on this browser'))
	const refused = show({ error: 'handle already taken', field: 'handle', handle: 'bob' })
	expect(refused).toMatch(/value="bob" aria-invalid="true"/)
	expect(refused).toMatch(/id="settings-handle-error"[^>]*>handle already taken/)
})

test('the steps to install are for members, and name both kinds of phones', async () => {
	const install = await import('./install/+page.server.ts'), { default: Install } = await import('./install/+page.svelte')
	const load = (who: object | null) => (install.load as unknown as (e: unknown) => Promise<unknown>)({ parent: async () => ({ me: who }) })
	await expect(load(null)).rejects.toMatchObject({ location: '/login' })
	await expect(load({ ...me, isAnonymous: true })).rejects.toMatchObject({ location: '/settings' })
	const html = render(Install, { props: { data: { me, site: { name: 'Garden' } } } } as never).body
	for (const part of ['Garden on your phone', 'Android', 'iPhone', 'Add to Home Screen', 'password', 'Vivaldi', 'only make a shortcut']) expect(html).toContain(part)
})
