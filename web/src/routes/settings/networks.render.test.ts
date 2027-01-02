import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {} } }))
const { default: Page } = await import('./networks/+page.svelte')

const net = (network: string, here: object | null = null, elsewhere: string | null = null) => ({ network, here, elsewhere })
const member = { who: 'member', available: true, networks: [net('mastodon'), net('bluesky')], devices: [], open: [], done: null, problem: null }
const page = (data: object, form: object | null = null) => render(Page, { props: { data, form } } as never).body.replace(/<!--.*?-->/g, '')
const words = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

test('nothing connected: a labelled field for each, and what RSC may do there', () => {
	const html = page(member)
	expect(html).toMatch(/<label for="mastodon">[^<]*server[^<]*<\/label>[\s\S]*<input id="mastodon" name="address"[^>]*required/)
	expect(html).toMatch(/<label for="bluesky">[^<]*handle[^<]*<\/label>[\s\S]*<input id="bluesky" name="address"/)
	expect(html.match(/action="\?\/connect"/g)).toHaveLength(2)
	expect(html).not.toContain('?/disconnect')
	expect(words(html)).toMatch(/write, change and delete posts/)
	expect(words(html)).toMatch(/pictures/)
	expect(words(html)).toMatch(/never[^.]*direct messages/)
	expect(words(html)).not.toMatch(/token|oauth|\bkeys?\b/i)
})

test('what came back from there is under Moderation: one line leads to it', () => {
	const html = page({ ...member, networks: [net('mastodon', { address: 'ann@garden.example', ticked: true })] })
	expect(html.match(/href="\/settings\/moderation"/g)).toHaveLength(1)
	expect(html).not.toMatch(/name="mode"|\?\/(answer|lift|mode)/)
})

test('connected: the address and Disconnect behind a second step; on another device: the same account offered', () => {
	const html = page({ ...member, networks: [net('mastodon', { address: 'ann@garden.example', ticked: true }), net('bluesky', null, 'ann.example')] })
	expect(words(html)).toContain('Connected on this device as @ann@garden.example.')
	expect(html).toMatch(/<details class="confirm-gate[\s\S]*Copies that are already there stay[\s\S]*Confirm disconnect/)
	expect(words(html)).toContain('Not connected on this device. Another device is connected as @ann.example.')
	expect(html).toMatch(/<input id="bluesky"[^>]*value="ann\.example"/)
	expect(html).toContain('Connect this device')
	expect(html.match(/action="\?\/disconnect"/g)).toHaveLength(2) // the only way to another account
	expect(page({ ...member, networks: [net('mastodon', null, 'ann@garden.example')] })).toMatch(/<input id="mastodon"[^>]*value="garden\.example"/)
	expect(page({ ...member, networks: [net('bluesky', null, 'did:plc:abc')] })).toMatch(/<input id="bluesky"[^>]*value=""/)
})

test('a problem stands with its network, tied to the field, and what was typed stays', () => {
	const html = page(member, { network: 'bluesky', typed: 'ann', problem: 'No account.' })
	expect(html).toMatch(/<input id="bluesky"[^>]*value="ann"[^>]*aria-invalid="true" aria-describedby="bluesky-problem"/)
	expect(html).toMatch(/id="bluesky-problem"[^>]*role="alert"[^>]*>No account\./)
	expect(html).not.toContain('mastodon-problem')
	expect(page({ ...member, problem: { network: 'mastodon', text: 'Too long.' } })).toMatch(/id="mastodon-problem"[^>]*role="alert"[^>]*>Too long\./)
})

test('not here: without a public address, for guests and for people who wait', () => {
	expect(words(page({ ...member, available: false }))).toMatch(/public address/)
	expect(words(page({ who: 'guest', registrationOpen: true }))).toMatch(/registered members/)
	expect(words(page({ who: 'waiting' }))).toMatch(/approved/)
	for (const d of [{ ...member, available: false }, { who: 'guest' }, { who: 'waiting' }]) expect(page(d)).not.toContain('<form')
})

test('what is open: each copy with the start of its post', () => {
	expect(page(member)).not.toContain('Unfinished copies')
	const open = [{ postId: 'p1', network: 'mastodon', server: 'https://garden.example', url: null, state: 'refused', why: null, postGone: false, text: 'The ferns <b>', here: true }]
	const html = page({ ...member, open }, { copy: 'Taken off the list.' })
	expect(html).toContain('Unfinished copies')
	expect(html).toMatch(/href="\/post\/p1"[^>]*>The ferns &lt;b/)
	expect(html).toMatch(/role="status"[^>]*>Taken off the list\./)
	expect(page({ ...member, open }, { error: 'No.' })).toMatch(/role="alert"[^>]*>No\./)
})

const dev = (over: object = {}) => ({ id: 'd1', name: 'Firefox on Android', here: true, together: true, connected: true, addedAt: '2026-12-31T00:00:00Z', usedAt: '2026-12-31T00:00:00Z', ...over })
const on = { ...member, networks: [net('mastodon', { address: 'ann@garden.example', ticked: true }), net('bluesky')] }

test('devices: this one is not removed here, others are, and only a connected one gives a code', () => {
	const html = page({ ...on, devices: [dev(), dev({ id: 'd2', name: '', here: false, together: false })] })
	expect(html.match(/action="\?\/remove#devices"/g)).toHaveLength(1)
	expect(html).toMatch(/name="id" value="d2"[\s\S]*logged out of RSC/)
	expect(words(html)).toContain('Connected by itself')
	expect(html).toContain('Add a device')
	// Two that are connected apart can still be joined; two that share everything need no code.
	expect(html).toMatch(/Use the connections of your other device[\s\S]*<input id="code"/)
	expect(page({ ...on, devices: [dev(), dev({ id: 'd2', here: false })] })).not.toContain('id="code"')
	// Its access ended, and there is no other device.
	expect(page({ ...member, devices: [dev()] })).not.toContain('id="code"')
	expect(page({ ...member }, { removed: true })).toContain('Removed, and logged out.')
	const shown = page({ ...on, devices: [dev()] }, { code: 'ABCD2345', link: 'x', qr: { size: 21, path: 'M0 0h1v1h-1z' } })
	expect(shown).toMatch(/<svg class="qr[^"]*"[^>]*role="img"[\s\S]*ABCD2345/)
	const other = page({ ...member, devices: [dev({ here: false, together: false })] })
	expect(other).toMatch(/This device is not connected[\s\S]*action="\?\/add"[\s\S]*<input id="code"/)
	expect(other).not.toContain('action="?/code')
	expect(page(member)).not.toContain('Your devices')
})

test('the own website: offered if it is known, not mistaken for the login, and where likes go', () => {
	const with_ = (over: object, more: object = {}) => page({ ...member, knownSite: 'https://ann.example/', acts: null, networks: [{ ...net('site'), ...over }, net('mastodon')], ...more })
	const html = with_({})
	expect(html).toMatch(/<h3[^>]*>Your website<\/h3>/)
	expect(html).toMatch(/<input id="site"[^>]*value="ann\.example"/)
	expect(words(html)).toContain('This is not the login under')
	expect(html).not.toContain('?/acts')
	const on = with_({ here: { address: 'ann.example', ticked: true } }, { acts: true })
	expect(words(on)).toContain('Connected on this device as ann.example.')
	expect(on).toMatch(/action="\?\/acts#acts"[\s\S]*name="on" checked/)
	expect(with_({ here: { address: 'ann.example', ticked: true } }, { acts: false })).not.toMatch(/name="on" checked/)
})
