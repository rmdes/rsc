import { test, expect, beforeEach } from 'vitest'
import { loadDraft, restoredText, saveDraft } from './draft.ts'

const store = new Map<string, string>()
globalThis.localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
} as Storage

beforeEach(() => store.clear())

test('save then load round-trips a draft', () => {
	saveDraft('compose', { content: 'hello **world**' })
	expect(loadDraft('compose')).toEqual({ content: 'hello **world**' })
})

test('a never-saved key loads as an empty draft', () => {
	expect(loadDraft('compose')).toEqual({})
})

test('corrupt stored JSON loads as an empty draft', () => {
	store.set('rsc:draft:compose', '{nope')
	expect(loadDraft('compose')).toEqual({})
})

test('a non-object stored value loads as an empty draft', () => {
	store.set('rsc:draft:compose', '123')
	expect(loadDraft('compose')).toEqual({})
})

test('saving an all-blank draft removes the stored entry', () => {
	saveDraft('compose', { content: 'x' })
	saveDraft('compose', { content: '  ' })
	expect(store.has('rsc:draft:compose')).toBe(false)
})

test('keys are namespaced per composer', () => {
	saveDraft('compose', { content: 'a' })
	saveDraft('reply:p-1', { content: 'b' })
	expect(loadDraft('compose').content).toBe('a')
	expect(loadDraft('reply:p-1').content).toBe('b')
})

const tab = () => {
	const own = new Map<string, string>()
	return { getItem: (k: string) => own.get(k) ?? null, setItem: (k: string, v: string) => void own.set(k, v), removeItem: (k: string) => void own.delete(k) } as Storage
}

test('a draft of one tab is not touched by another, nor by the shared ones', () => {
	const a = tab(), b = tab()
	globalThis.sessionStorage = b
	saveDraft('reply-page', { content: 'B, unfinished' }, 'tab')
	globalThis.sessionStorage = a
	expect(loadDraft('reply-page', 'tab')).toEqual({})
	saveDraft('reply-page', { content: 'A', sent: '1' }, 'tab')
	saveDraft('reply-page', {}, 'tab') // published
	globalThis.sessionStorage = b
	expect(loadDraft('reply-page', 'tab').content).toBe('B, unfinished')
	expect(loadDraft('reply-page')).toEqual({})
})

test('a browser that refuses the storage itself: no draft, no error', () => {
	Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => { throw new Error('SecurityError') } })
	expect(loadDraft('x', 'tab')).toEqual({})
	expect(() => saveDraft('x', { content: 'a' }, 'tab')).not.toThrow()
})

test('what stands in the field once the scripts run: typed early, then refused, then the draft', () => {
	saveDraft('k', { content: 'draft' })
	expect(restoredText('k', '', undefined)).toBe('draft')
	expect(restoredText('k', 'refused', 'refused')).toBe('refused')
	expect(restoredText('k', 'typed', undefined)).toBe('draft\n\ntyped') // neither is lost
	expect(restoredText('k', 'draft', undefined)).toBe('draft') // the browser filled the field again
	expect(restoredText('k', 'my draft, longer', undefined)).toBe('my draft, longer')
	expect(restoredText('none', 'typed', undefined)).toBe('typed')
	expect(restoredText('k', 'refused and more', 'refused')).toBe('refused and more')
	expect(restoredText('none', '', undefined)).toBe('')
})
