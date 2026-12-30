import { test, expect, vi } from 'vitest'
import { answeredPage, childrenOf, fetchThread, replyTarget, underResponses } from './wedge'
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

test('fetchThread takes the conversation of a deleted post, but not an empty one or an error', async () => {
	const answer = (status: number, entries: TimelineEntry[]) => vi.stubGlobal('fetch', async () => Response.json({ thread: entries }, { status }))
	for (const status of [200, 410]) {
		answer(status, thread)
		expect(await fetchThread('root')).toHaveLength(4)
	}
	for (const [status, entries] of [[410, []], [404, []], [500, thread]] as const) {
		answer(status, [...entries])
		await expect(fetchThread('root')).rejects.toThrow(`thread ${status}`)
	}
	vi.unstubAllGlobals()
})

test('answeredPage: the page elsewhere that a member\'s post answers, else nothing', () => {
	const of = (over: Partial<TimelineEntry>) => answeredPage({ ...entry('p', null), ...over })
	expect(of({ replyAddress: 'https://far.example/1' })).toBe('https://far.example/1')
	expect(of({ replyAddress: 'https://far.example/1', inReplyToPostId: 'x' })).toBeNull() // a reply to a post here
	expect(of({ replyAddress: 'https://far.example/1', source: 'remote' })).toBeNull()
	for (const bare of [undefined, null, '', 'urn:x:1', 'javascript:alert(1)']) expect(of({ replyAddress: bare })).toBeNull()
})
