import { test, expect } from 'vitest'
import { postMeta, nameMeta } from './meta.ts'
import type { TimelineEntry } from '#lib/types.ts'

const entry = (over: Partial<TimelineEntry> = {}): TimelineEntry & { contentHtml: string } => ({
	id: 'p1', title: null, content: 'Hello there', contentHtml: '<p>Hello there</p>', url: null, publishedAt: '2026-12-29T00:00:00.000Z',
	source: 'local', author: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, ...over
})

test('a local post: first words in the title, our own address', () => {
	const m = postMeta(entry(), 'RSC')
	expect(m).toMatchObject({ title: 'Hello there — RSC', ogTitle: 'Ann', description: 'Hello there', type: 'article', alt: 'Ann: Hello there' })
	expect(m.image).toMatch(/^\/post\/p1\/card\.jpg\?v=[0-9a-f]{10}$/)
	expect(m.canonical).toBeUndefined()
})

test('a remote post names its original for search engines', () => {
	expect(postMeta(entry({ source: 'remote', url: 'https://ann.test/1' }), 'RSC').canonical).toBe('https://ann.test/1')
	expect(postMeta(entry({ source: 'remote', url: null }), 'RSC').canonical).toBeUndefined()
	expect(postMeta(entry({ source: 'local', url: 'https://rsc.test/post/p1' }), 'RSC').canonical).toBeUndefined()
})

test('the picture address changes with text, author, site name and photo', () => {
	const image = (e = entry(), site = 'RSC') => postMeta(e, site).image
	const all = [image(), image({ ...entry(), contentHtml: '<p>Edited</p>' }), image(entry({ author: { ...entry().author, displayName: 'Bo' } })), image(entry(), 'River'),
		image({ ...entry(), contentHtml: '<p>Hello there<img src="https://x.test/a.jpg" /></p>' })]
	expect(new Set(all).size).toBe(all.length)
	expect(image()).toBe(all[0])
})

test('no card for another alphabet; an unavailable post is not listed', () => {
	expect(postMeta({ ...entry(), contentHtml: '<p>静かな復活</p>' }, 'RSC').image).toBeUndefined()
	expect(postMeta(entry({ placeholder: true }), 'RSC')).toEqual({ title: 'Conversation — RSC', noindex: true })
	expect(postMeta(undefined, 'RSC')).toEqual({ title: 'Conversation — RSC', noindex: true })
})

test('people and publishers', () => {
	expect(nameMeta({ title: '@ann', name: 'Ann', line: '@ann', path: '/u/ann' }, 'River')).toMatchObject({
		title: '@ann — River', ogTitle: 'Ann', description: 'Posts by Ann on River', type: 'profile', alt: 'Ann'
	})
})

test('the bio describes a person, on one line and cut to 200', () => {
	const describe = (bio?: string) => nameMeta({ title: '@ann', name: 'Ann', line: '@ann', path: '/u/ann', bio }, 'River').description
	expect(describe('Bakes bread.\nWrites.')).toBe('Bakes bread. Writes.')
	expect([...describe('é '.repeat(250))!].length).toBeLessThanOrEqual(200)
	expect(describe('')).toBe('Posts by Ann on River')
})
