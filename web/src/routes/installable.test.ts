import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { GET as manifest } from './manifest.webmanifest/+server.ts'
import { GET as icon } from './app-icon.png/+server.ts'
import { iconPath } from '#lib/server/app-icon.ts'
import { GROUNDS, barColours } from '#lib/look.ts'

// `read` needs the running server.
vi.mock('$app/server', () => ({ read: () => new Response(readFileSync(new URL('../lib/assets/app-icon.png', import.meta.url))) }))

const AT = '2026-12-31T10:00:00.000Z'
const core = (site: object | null, status = 200) => vi.fn(async (u: string) =>
	u.endsWith('/site-icon') ? new Response('png', { status: site && (site as { icon?: string }).icon ? 200 : 404, headers: { 'content-type': 'image/png' } })
	: status === 200 ? Response.json({ site: { name: null, description: null, imageUrl: null, icon: null, ...site }, palette: 'nord' }) : new Response('', { status }))
const down = async () => { throw new TypeError('fetch failed') }
const ask = (get: unknown, fetch: unknown, q = '') => (get as (e: object) => Promise<Response>)({ fetch, url: new URL(`https://rsc.test/x${q}`) })

test('the description has the name, icon and colours of the site', async () => {
	const res = await ask(manifest, core({ name: 'Paul’s river', description: 'Feeds, slowly.', icon: AT }))
	expect([res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual(['application/manifest+json', 'no-cache'])
	const m = await res.json()
	expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', name: 'Paul’s river', short_name: 'Paul’s river', description: 'Feeds, slowly.', display: 'standalone', background_color: '#eceff4', theme_color: '#eceff4' })
	expect(m.icons).toHaveLength(4)
	for (const i of m.icons) expect(i).toMatchObject({ src: iconPath(AT), type: 'image/png' })
	expect(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '192x192 maskable', '512x512 any', '512x512 maskable'])
	expect(m.shortcuts.map((s: { url: string }) => s.url)).toEqual(['/new?type=note', '/new?type=bookmark', '/for-you'])
	expect(m.share_target).toEqual({ action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'pictures', accept: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }] } })
	expect(await (await ask(manifest, core(null))).json()).toMatchObject({ name: 'RSC', short_name: 'RSC' })
})

test('while core is down there is no description and no icon: phones keep what they have', async () => {
	for (const f of [down, core(null, 500)]) for (const get of [manifest, icon]) {
		const res = await ask(get, f, '?v=x')
		expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store'])
	}
})

test('the site has an icon but it does not come: no orange one in its place', async () => {
	const own = core({ icon: AT })
	for (const fails of [down, async () => new Response('', { status: 500 })]) {
		const res = await ask(icon, (u: string) => (u.endsWith('/site-icon') ? fails() : own(u)), iconPath(AT).slice('/app-icon.png'.length))
		expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store'])
	}
})

test('the icon: the site\'s own, else the orange one, kept long only under its present address', async () => {
	const own = core({ icon: AT })
	const now = await ask(icon, own, iconPath(AT).slice('/app-icon.png'.length))
	expect([await now.text(), now.headers.get('cache-control')]).toEqual(['png', 'public, max-age=31536000, immutable'])
	expect((await ask(icon, own, '?v=old')).headers.get('cache-control')).toBe('no-cache')
	const orange = await ask(icon, core(null), iconPath(null).slice('/app-icon.png'.length))
	expect([orange.status, orange.headers.get('content-type'), orange.headers.get('cache-control')]).toEqual([200, 'image/png', 'public, max-age=31536000, immutable'])
	const png = Buffer.from(await orange.arrayBuffer())
	expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512])
})

test('the colours of the bar are the grounds in app.css', () => {
	const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8')
	for (const [palette, [light, dark]] of Object.entries(GROUNDS)) {
		const block = css.slice(css.indexOf(`[data-palette='${palette}']`))
		expect(/--color-background: light-dark\((#\w+), (#\w+)\)/.exec(block)!.slice(1), palette).toEqual([light, dark])
	}
	expect(barColours({ mode: 'auto', palette: 'nord' })).toEqual(GROUNDS.nord)
	expect(barColours({ mode: 'dark', palette: 'nord' })).toEqual([GROUNDS.nord[1], GROUNDS.nord[1]])
})
