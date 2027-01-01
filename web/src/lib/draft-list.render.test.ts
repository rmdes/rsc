import { beforeEach, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { newDraft, type Draft } from './drafts.ts'

const box = vi.hoisted(() => ({ drafts: { list: [] as unknown[], works: true, note: '', busy: false } }))
vi.mock('./drafts.svelte.ts', () => ({ drafts: box.drafts, keepDraft: () => ({ draft: null, busy: false, safe: true }), keepPictures: () => ({ list: [] }) }))
vi.mock('$app/state', () => ({ page: { data: {} } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ goto: () => {}, invalidateAll: () => {} }))
const { default: DraftList } = await import('./DraftList.svelte')
const { default: ComposerDialog } = await import('./ComposerDialog.svelte')

const html = (c: unknown, props: object) => render(c as never, { props } as never).body.replace(/<!--.*?-->/g, '')
const words = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
const list = (...all: Partial<Draft>[]) => html(DraftList, { list: all.map((d) => newDraft('u1', { written: Date.now() - 5 * 60_000, ...d })), open() {}, remove() {} })
beforeEach(() => { box.drafts.list = []; box.drafts.works = true })

test('a draft: its type, its first words, when, and a Delete that names it', () => {
	const out = list({ type: 'article', title: 'Ice', content: 'on the canals' })
	expect(words(out)).toMatch(/^Article · .*5.* Ice Delete Drafts are only on this device\.$/)
	expect(out).toContain('aria-label="Delete draft: Ice"')
	expect(out).toContain('<time')
	expect(words(list({ content: 'x'.repeat(300) }))).toMatch(/ x{120} /)
})

test('its state in words, with the reason', () => {
	expect(words(list({ content: 'a' }))).not.toMatch(/Waiting|sent/)
	expect(words(list({ content: 'a', state: 'waiting' }))).toContain('Waiting for a connection')
	const full = words(list({ content: 'a', state: 'waiting', why: 'You already have 10 posts waiting for review.' }))
	expect(full).toContain('10 posts waiting')
	expect(full).not.toContain('for a connection')
	const refused = list({ content: 'a', state: 'refused', why: 'That post is gone.', link: '/post/p' })
	expect(words(refused)).toContain("Couldn't be sent: That post is gone.")
	expect(refused).toMatch(/<a href="\/post\/p"[^>]*>Look at it/)
	const before = words(list({ content: 'a', why: 'It went out before you changed it.' }))
	expect(before).toContain('It went out before you changed it.')
	expect(before).not.toContain("Couldn't")
})

test('without words it says what it is about', () => {
	expect(words(list({ type: 'like', about: { url: 'https://news.example/ice?x=1' } }))).toContain('news.example/ice')
	expect(words(list({ type: 'like', about: { url: 'https://news.example/ice', words: 'Ice on the canals' } }))).toContain('Ice on the canals')
	expect(words(list({ type: 'photo' }))).toContain('Without words')
})

test('the words of a draft are text, never HTML', () => {
	const out = list({ title: '<img src=x onerror=alert(1)>' }, { content: 'a <b onclick="x()">b</b>' }, { about: { words: '<i>c</i>' } }, { content: 'a', why: '<u>d</u>', state: 'refused' })
	expect(out).not.toMatch(/<img|<b |<i>|<u>/)
})

test('the button of New says how many there are', () => {
	const button = () => html(ComposerDialog, { link: '/new', action: '/?tab=all&/compose', me: null })
	expect(button()).toContain('aria-label="New"')
	expect(button()).not.toContain('draft-dot')
	box.drafts.list = [1, 2, 3]
	expect(button()).toContain('aria-label="New, 3 drafts"')
	expect(button()).toContain('draft-dot')
	box.drafts.list = [1]
	expect(button()).toContain('aria-label="New, 1 draft"')
	box.drafts.works = false // nothing is kept, so there is no list
	expect(button()).toContain('aria-label="New"')
})
