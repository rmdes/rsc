import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/') } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
const about = await import('./+page.server.ts')
const admin = await import('../admin/about/+page.server.ts')
const { default: About } = await import('./+page.svelte')
const { default: Edit } = await import('../admin/about/+page.svelte')

const site = { name: 'Bee Talk', description: 'Everything about bees.', imageUrl: null }
const cookies = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const load = async (page: { load: unknown }, text: string | null) =>
	(await (page.load as (e: unknown) => Promise<unknown>)({ fetch: async () => Response.json({ text }), parent: async () => ({ site }), url: new URL('http://x/'), cookies })) as { contentHtml: string; text: string; own: boolean; meta: { description: string; title: string } }
const show = (data: object) => render(About, { props: { data: { site, ...data } } } as never).body

test('the admin\'s text is the page, through the gate, and describes it to others', async () => {
	const data = await load(about, '## For beekeepers\n\n**Honey.** <script>alert(1)</script> [Join](/register)')
	const html = show(data)
	for (const part of ['About Bee Talk', '<h2>For beekeepers</h2>', '<strong>Honey.</strong>', 'href="/register"']) expect(html).toContain(part)
	expect(html).not.toContain('<script>alert')
	expect(html).not.toContain('Textcasting')
	expect(data.meta).toMatchObject({ title: 'About Bee Talk', description: expect.stringContaining('For beekeepers') })
})

test('without one: a short text that starts with the site\'s own description', async () => {
	const html = show(await load(about, null))
	expect(html.indexOf('Everything about bees.')).toBeGreaterThan(0)
	expect(html).toContain('href="https://github.com/rmdes/rsc"')
})

test('the editor starts from what is shown; RSC\'s text can be brought back only when it was replaced', async () => {
	const fresh = render(Edit, { props: { data: await load(admin, null), form: null } } as never).body
	expect(fresh).toContain('Everything about bees.')
	expect(fresh).not.toContain('value="reset"')
	const own = render(Edit, { props: { data: await load(admin, 'Mine'), form: null } } as never).body
	expect(own).toContain('Mine')
	expect(own).toContain('value="reset"')
})

test('saving sends the text; the text nobody changed is not stored; a refusal keeps what was written', async () => {
	const sent: unknown[] = []
	const save = async (fields: Record<string, string>, status = 200) => {
		const fetch = async (_u: string, init?: RequestInit) => { if (init?.method === 'PUT') sent.push(JSON.parse(String(init.body)).text); return Response.json(status === 200 ? { ok: true } : { error: 'text invalid' }, { status }) }
		return (admin.actions.default as unknown as (e: unknown) => Promise<unknown>)({ request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), fetch, url: new URL('http://x/'), cookies })
	}
	const start = 'Start\n\ntext'
	expect(await save({ content: 'Mine', start })).toEqual({ saved: true })
	await save({ content: 'Start\r\n\r\ntext', start: 'Start\r\n\r\ntext' })
	await save({ content: 'whatever', start, verb: 'reset' })
	expect(sent).toEqual(['Mine', '', ''])
	expect(await save({ content: 'Long', start }, 400)).toMatchObject({ status: 400, data: { text: 'Long' } })
})
