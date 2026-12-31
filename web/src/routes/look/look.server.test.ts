import { expect, test, vi } from 'vitest'
import { isRedirect } from '@sveltejs/kit'
import { POST } from './+server.ts'
import { readViews } from '#lib/views.ts'

async function choose(fields: Record<string, string>, jar: Record<string, string> = {}, origin = 'https://rsc.test') {
	const set = vi.fn((name: string, value: string, _options: object) => void (jar[name] = value))
	const event = { url: new URL(`${origin}/look`), request: new Request(`${origin}/look`, { method: 'POST', body: new URLSearchParams(fields) }), cookies: { get: (name: string) => jar[name], set } }
	const gone = await Promise.resolve(POST(event as never)).catch((e) => e)
	if (!isRedirect(gone)) throw gone
	return { set, jar, to: gone.location, status: gone.status }
}

test('a view goes into its own cookie and leaves those of the other places', async () => {
	const { set, jar, to, status } = await choose({ place: 'public', view: 'rich', to: '/?tab=public' }, { 'rsc.views': 'local.list_pages.cards' })
	expect([status, to]).toEqual([303, '/?tab=public'])
	expect(set).toHaveBeenCalledExactlyOnceWith('rsc.views', expect.any(String), expect.objectContaining({ path: '/', httpOnly: false, sameSite: 'lax', secure: true }))
	expect(readViews(jar['rsc.views'])).toEqual({ ...readViews(undefined), local: 'list', pages: 'cards', public: 'rich' })
	expect((await choose({ place: 'public', view: 'rich' }, {}, 'http://rsc.test')).set.mock.calls[0][2]).toMatchObject({ secure: false })
})

test('light or dark alone does not pin the palette of the site; a palette keeps the mode', async () => {
	const look = async (fields: Record<string, string>, old?: string) => (await choose(fields, old === undefined ? {} : { 'rsc.look': old })).jar['rsc.look']
	expect(await look({ mode: 'dark' })).toBe('dark.')
	expect(await look({ mode: 'dark' }, 'light.')).toBe('dark.')
	expect(await look({ mode: 'dark' }, 'light.nord')).toBe('dark.nord')
	expect(await look({ palette: 'gruvbox' })).toBe('auto.gruvbox')
	expect(await look({ palette: 'gruvbox' }, 'dark.nord')).toBe('dark.gruvbox')
	// Nothing hostile is carried over from the old cookie.
	expect(await look({ mode: 'dark' }, 'x.<script>')).toBe('dark.')
	expect(await look({ palette: 'nord' }, 'constructor.x')).toBe('auto.nord')
})

test('an unknown value changes nothing', async () => {
	const unknown: Record<string, string>[] = [{}, { place: 'public' }, { view: 'full' }, { place: 'public', view: 'wide' }, { place: '__proto__', view: 'full' }, { place: 'constructor', view: 'full' }, { mode: 'evil' }, { mode: 'constructor', palette: '__proto__' }, { palette: 'nord; path=/x' }]
	for (const fields of unknown) expect((await choose(fields)).set, JSON.stringify(fields)).not.toHaveBeenCalled()
})

test('the way back never leaves the site', async () => {
	const back = async (to: string) => (await choose({ mode: 'dark', to })).to
	expect(await back('/post/p1?a=1&b=2')).toBe('/post/p1?a=1&b=2')
	for (const to of ['', '//evil.example', 'https://evil.example', 'http://rsc.test/x', 'https://rsc.test@evil.example/', 'https://rsc.test.evil.example/', 'javascript:alert(1)', '/\\evil.example', '\\\\evil.example', '\t//evil.example', '/\t/evil.example', 'data:text/html,x']) {
		const at = await back(to)
		expect(new URL(at, 'https://rsc.test/look').origin, `${JSON.stringify(to)} → ${at}`).toBe('https://rsc.test')
	}
	// Of this site only at first sight: SvelteKit refuses to send anybody there.
	for (const to of ['blob:https://rsc.test/x', 'https://rsc.test//evil.example', '/.//evil.example', '/x/..//evil.example']) await expect(back(to), to).rejects.not.toHaveProperty('location')
})
