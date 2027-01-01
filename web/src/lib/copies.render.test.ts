import { beforeEach, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from './types.ts'
import { missedChange } from './networks.ts'

const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> } }))
vi.mock('$app/state', () => at)
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ goto: () => {}, invalidateAll: () => {} }))
const { default: CopyTicks } = await import('./CopyTicks.svelte')
const { default: CopiesLine } = await import('./CopiesLine.svelte')
const { default: CopyTrouble } = await import('./CopyTrouble.svelte')
const { default: LeftCopies } = await import('./LeftCopies.svelte')
const { default: RemovePost } = await import('./RemovePost.svelte')
const { default: NewFields } = await import('./NewFields.svelte')

const html = (c: unknown, props: object = {}) => render(c as never, { props } as never).body.replace(/<!--.*?-->/g, '')
const words = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/ ([.,:])/g, '$1').trim()
const ann = { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' as const }
const both = [{ network: 'mastodon', url: 'https://garden.example/@ann/1' }, { network: 'bluesky', url: 'https://bsky.app/profile/a/post/1' }] as TimelineEntry['copies']
const post = (over: Partial<TimelineEntry> = {}): TimelineEntry => ({ id: 'p1', title: null, content: 'x', url: null, publishedAt: '2026-12-30T00:00:00.000Z', source: 'local', author: ann, ...over })
const copies = { form: 'f1', member: 'u1', networks: [{ network: 'mastodon', ticked: true }, { network: 'bluesky', ticked: false }] }

beforeEach(() => { at.page.data = {} })

test('ticks: plain boxes for the connected networks, the last choice ticked, with the form and the member', () => {
	expect(html(CopyTicks).trim()).toBe('')
	at.page.data = { copies }
	const out = html(CopyTicks)
	expect(out).toMatch(/role="group"[^>]*aria-labelledby="([^"]+)"[\s\S]*id="\1"[^>]*>Also post to/)
	expect(out).toMatch(/<label[^>]*><input type="checkbox" name="copy" value="mastodon" checked[^>]*> Mastodon<\/label>/)
	expect(out).toMatch(/<label[^>]*><input type="checkbox" name="copy" value="bluesky"(?! checked)[^>]*> Bluesky<\/label>/)
	expect(out).toMatch(/type="hidden" name="copies" value="f1-[^"]+"/)
	expect(out).toMatch(/type="hidden" name="copiesFor" value="u1"/)
	expect(words(out)).toMatch(/public/i)
	at.page.data = { copies: { ...copies, networks: [copies.networks[1]] } }
	expect(html(CopyTicks)).not.toContain('mastodon')
})

test('connected on another device only: it says so and leads there, beside the boxes of this one', () => {
	at.page.data = { me: { networks: ['mastodon', 'bluesky'] } }
	const out = html(CopyTicks)
	expect(words(out)).toBe('Mastodon and Bluesky are not connected on this device. Connect here to post there too')
	expect(out).toContain('href="/settings/networks"')
	expect(out).not.toContain('<input')
	at.page.data = { me: { networks: ['mastodon', 'bluesky'] }, copies: { ...copies, networks: [copies.networks[0]] } }
	expect(words(html(CopyTicks))).toMatch(/Also post to Mastodon .*Bluesky is not connected on this device/)
	at.page.data = { me: { networks: ['mastodon', 'bluesky'] }, copies }
	expect(words(html(CopyTicks))).not.toContain('not connected')
})

test('the form of a new post has them, but not that of a like', () => {
	expect(html(NewFields, { type: 'note' })).not.toContain('Also post to')
	at.page.data = { copies }
	for (const type of ['note', 'article', 'reply', 'quote']) expect(html(NewFields, { type })).toMatch(/name="copy"[\s\S]*<\/button>/)
	// The two networks get none of these.
	for (const type of ['repost', 'like', 'bookmark']) expect(html(NewFields, { type })).toMatch(/<fieldset disabled[^>]* hidden[^>]*>\s*<div class="copies/)
	expect(html(NewFields, { type: 'reply' })).not.toMatch(/<fieldset disabled[^>]*>\s*<div class="copies/)
})

test('the author reads that a change did not reach a copy', () => {
	expect(missedChange({ network: 'mastodon', state: 'sent', why: 'It did not answer.' })).toBe('The copy on Mastodon does not have your last change. It did not answer.')
	expect(missedChange({ network: 'mastodon', state: 'sent', why: null })).toBeNull()
	expect(missedChange({ network: 'mastodon', state: 'refused', why: 'No.' })).toBeNull()
})

test('where the copies are, for everybody', () => {
	expect(html(CopiesLine, { post: post() })).toBe('')
	expect(html(CopiesLine, { post: post({ copies: [{ network: 'mastodon', url: 'javascript:alert(1)' }] }) })).toBe('')
	const out = html(CopiesLine, { post: post({ copies: both }) })
	expect(words(out)).toBe('Also on Mastodon and Bluesky')
	expect(out).toContain('href="https://garden.example/@ann/1"')
	expect(out).not.toContain('u-syndication')
	const marked = html(CopiesLine, { post: post({ copies: both }), mf: true })
	expect(marked.match(/<a [^>]*u-syndication[^>]*rel="nofollow noopener"|<a [^>]*rel="nofollow noopener"[^>]*u-syndication/g)).toHaveLength(2)
	expect(words(html(CopiesLine, { post: post({ copies: [both![1]] }) }))).toBe('Also on Bluesky')
})

const failed = { postId: 'p1', network: 'mastodon', state: 'refused', why: 'The Mastodon server did not answer.', url: null, postGone: false, here: true }
const verbs = (s: string) => [...s.matchAll(/name="do" value="(\w+)"/g)].map((m) => m[1])
test('a copy that failed or is left over: what happened, and only what can be done', () => {
	const show = (over: object) => html(CopyTrouble, { copy: { ...failed, ...over }, action: '?/copy' })
	const refused = show({})
	expect(words(refused)).toContain('Not posted to Mastodon. The Mastodon server did not answer.')
	expect(verbs(refused)).toEqual(['again', 'forget'])
	const unclear = show({ state: 'unclear' })
	expect(verbs(unclear)).toEqual(['again', 'forget'])
	expect(unclear).toMatch(/<details class="confirm-gate[\s\S]*Look on Mastodon first[\s\S]*value="again"/)
	const left = show({ postGone: true, state: 'sent', url: 'https://garden.example/@ann/1', why: null })
	expect(verbs(left)).toEqual(['delete', 'forget'])
	expect(left).toContain('href="https://garden.example/@ann/1"')
	expect(verbs(show({ postGone: true, state: 'unclear' }))).toEqual(['forget'])
	for (const over of [{}, { state: 'unclear' }, { postGone: true, state: 'sent' }]) {
		const away = show({ ...over, here: false })
		expect(verbs(away)).toEqual(['forget'])
		expect(away).toContain('href="/settings/networks"')
	}
	expect(words(show({ why: 'disconnected' }))).toContain('You disconnected the account.')
	expect(words(show({ why: 'this site was restarted' }))).toContain('The site was restarted before the copy went out.')
	expect(show({ why: '<b>x</b>' })).not.toContain('<b>')
})

test('what is left after deleting is named with its address', () => {
	expect(html(LeftCopies, { left: [] })).toBe('')
	const out = html(LeftCopies, { left: [{ network: 'mastodon', url: 'https://garden.example/@ann/1', state: 'sent' }, { network: 'bluesky', url: null, state: 'unclear' }] })
	expect(out).toMatch(/role="status"/)
	expect(words(out)).toContain('Mastodon: garden.example/@ann/1')
	expect(words(out)).toContain('Bluesky: perhaps')
	expect(out).toContain('href="/settings/networks"')
})

test('Remove says beside it that the copies go too, only where there are some and only to the author', () => {
	const button = (p: TimelineEntry, me: object = { user: ann }) => html(RemovePost, { post: p, me, action: '?/deletePost' })
	expect(words(button(post()))).toBe('Remove')
	const out = button(post({ copies: both }))
	const id = /<button[^>]*aria-describedby="([^"]+)"/.exec(out)?.[1]
	expect(out).toMatch(new RegExp(`id="${id}"[^>]*>Also deletes its copies on Mastodon and Bluesky\\.`))
	expect(words(button(post({ copies: [both![0]] })))).toContain('Also deletes its copy on Mastodon.')
	expect(button(post({ copies: both }), { user: { id: 'u2' }, isAdmin: true })).not.toContain('Also deletes')
})

test('the own website: a box named by its address, alone for a like, and named to everybody by its address', () => {
	const site = { network: 'site', ticked: false, address: 'ann.example' }
	at.page.data = { copies: { ...copies, acts: null, networks: [site, ...copies.networks] } }
	expect(words(html(CopyTicks))).toMatch(/^Also post to ann\.example Mastodon Bluesky/)
	const like = (acts: boolean | null) => { at.page.data = { copies: { ...copies, acts, networks: [site, ...copies.networks] } }; return html(CopyTicks, { acts: true }) }
	expect(words(like(true))).toBe('Also post to ann.example')
	// Not chosen yet: shown ticked, and what is sent is the choice.
	expect([like(null), like(true), like(false)].map((h) => /value="site" checked/.test(h))).toEqual([true, true, false])
	at.page.data = { me: { networks: ['site', 'mastodon'] } }
	expect(words(html(CopyTicks))).toMatch(/^Your website and Mastodon are not connected on this device/)
	expect(words(html(CopyTicks, { acts: true }))).toMatch(/^Your website is not connected/)
	expect(words(html(CopiesLine, { post: post({ copies: [{ network: 'site', url: 'https://www.ann.example/1' }, ...both!] as never }) }))).toBe('Also on ann.example, Mastodon and Bluesky')
})

test('the boxes are those of whom the layout remembers, whatever the page knows', () => {
	at.page.data = {}
	const context = new Map([['rsc:who', () => ({ me: { networks: ['mastodon', 'bluesky'] }, copies })]])
	const out = words(render(CopyTicks as never, { props: {}, context } as never).body.replace(/<!--.*?-->/g, ''))
	expect(out).toMatch(/Also post to Mastodon/)
})
