import { test, expect } from 'vitest'
import { childrenOf, replyTarget, underResponses } from './wedge'
import type { ThreadReply, TimelineEntry } from './types'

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

test('replyTarget: the address core gives, else the page here of a local parent', () => {
	const to = (over: Partial<TimelineEntry>) => replyTarget({ ...entry('r', 'p'), ...over })
	expect(to({ replyAddress: 'https://far.example/1', inReplyToRef: 'tag:far.example,1' })).toBe('https://far.example/1')
	expect(to({ inReplyToRef: 'p' })).toBe('/post/p') // a local parent, on an instance without a public address
	for (const bare of ['', 'ann', 'urn:x:1', 'javascript:alert(1)', null]) expect(to({ replyAddress: bare, inReplyToRef: bare })).toBeNull()
	expect(replyTarget(entry('r', null))).toBeNull()
})

test('underResponses: an answer hangs under its response while that is listed, everything else stays', () => {
	const response = { id: 'w1', postId: 'root', answers: ['r2', 'not-here'] } as ThreadReply
	const placed = underResponses(thread, [response])
	expect(childrenOf(placed, 'root').map((e) => e.id)).toEqual(['r1'])
	expect(childrenOf(placed, 'w1').map((e) => e.id)).toEqual(['r2'])
	expect(childrenOf(underResponses(thread, []), 'root').map((e) => e.id)).toEqual(['r1', 'r2'])
})
