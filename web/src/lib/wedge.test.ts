import { test, expect } from 'vitest'
import { childrenOf, replyTarget } from './wedge'
import type { TimelineEntry } from './types'

const entry = (id: string, parent: string | null): TimelineEntry => ({
	id,
	title: null,
	content: id,
	url: null,
	publishedAt: '',
	source: 'local',
	inReplyToPostId: parent,
	author: { id: 'a', handle: 'a', displayName: 'A', kind: 'local' }
})

const thread = [entry('root', null), entry('r1', 'root'), entry('r2', 'root'), entry('rr', 'r1')]

test('childrenOf returns direct children only', () => {
	expect(childrenOf(thread, 'root').map((e) => e.id)).toEqual(['r1', 'r2'])
	expect(childrenOf(thread, 'r1').map((e) => e.id)).toEqual(['rr'])
	expect(childrenOf(thread, 'rr')).toEqual([])
})

test('replyTarget: a remote parent by its own address, a local one by its page here, else what the reply names', () => {
	const to = (over: Partial<TimelineEntry>, ...known: TimelineEntry[]) => replyTarget({ ...entry('r', 'p'), ...over }, known)
	const local = { ...entry('p', null), url: 'https://old.example/post/p' }
	const remote = { ...local, source: 'remote' as const, url: 'https://far.example/1' }
	expect(to({}, local)).toBe('/post/p')
	expect(to({}, remote)).toBe('https://far.example/1')
	expect(to({ inReplyToRef: 'https://far.example/ref' }, { ...remote, url: null })).toBe('https://far.example/ref')
	expect(to({ inReplyToRef: 'https://rsc.example/post/p' })).toBe('https://rsc.example/post/p')
	expect(to({ inReplyToRef: 'p' })).toBe('/post/p') // a local parent, on an instance without a public address
	expect(to({ inReplyToPostId: null, inReplyTo: 'https://far.example/2' })).toBe('https://far.example/2')
	for (const bare of ['', 'ann', 'urn:x:1', 'javascript:alert(1)', null]) expect(to({ inReplyTo: bare, inReplyToRef: bare })).toBeNull()
	expect(replyTarget(entry('r', null), [])).toBeNull()
})
