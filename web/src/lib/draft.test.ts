import { test, expect, beforeEach } from 'vitest'
import { loadDraft, moveDraft, restoredText, saveDraft, shareKey } from './draft.ts'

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

test('what was shared has a draft of its own, which comes in place of the shared text', () => {
	Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: tab() })
	const open = (to: string, text = '', refused?: string) => restoredText(shareKey(to, text), refused ?? text, refused, 'tab', text)
	const write = (to: string, text: string, content: string) => saveDraft(shareKey(to, text), { content }, 'tab')
	expect(open('', 'First')).toBe('First')
	write('', 'First', 'Fir, shorter')
	expect(open('', 'Second')).toBe('Second') // not the words of the one before
	write('', 'Second', 'Second, longer')
	expect(open('', 'First')).toBe('Fir, shorter')
	expect(open('', 'First', 'refused')).toBe('refused')
	expect(restoredText(shareKey('', 'First'), 'First typed early', undefined, 'tab', 'First')).toBe('Fir, shorter\n\nFirst typed early')
	// Neither an address nor a text: nobody's words.
	expect(shareKey('')).toBe('')
	expect(open('')).toBe('')
})

test('words go along to another address, and are lost nowhere', () => {
	Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: tab() })
	const [A, B, C] = ['https://a.example/', 'https://b.example/', 'https://c.example/'].map((u) => shareKey(u))
	const at = (key: string) => loadDraft(key, 'tab')
	saveDraft(A, { content: 'words', title: '' }, 'tab')
	expect(moveDraft(A, A, { content: 'words', title: '' })).toBeNull()
	expect(at(A).content).toBe('words')
	expect(moveDraft(A, B, { content: 'words', title: 'T' })).toEqual({ to: B, had: {} })
	expect(at(A)).toEqual({}) // B is posted, A is shared again: empty
	expect(at(B)).toEqual({ content: 'words', title: 'T' })
	saveDraft(C, { content: 'older', title: 'Older' }, 'tab')
	moveDraft(B, C, { content: 'words', title: 'T' })
	expect(at(C)).toEqual({ content: 'older\n\nwords', title: 'Older' })
	expect(moveDraft(A, C, { content: ' ', title: '' })).toBeNull()
	expect(at(C).content).toBe('older\n\nwords')
	expect(moveDraft(C, shareKey(''), { content: 'x', title: '' })).toBeNull() // no address was typed
	expect(at(C).content).toBe('older\n\nwords')
})

test('the page of B was stopped, and another address entered: B has again what it had', () => {
	Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: tab() })
	const [A, B, C] = ['https://a.example/', 'https://b.example/', 'https://c.example/'].map((u) => shareKey(u))
	const at = (key: string) => loadDraft(key, 'tab')
	const words = { content: 'words', title: '' }
	saveDraft(B, { content: 'older' }, 'tab')
	const once = moveDraft(A, B, words)
	expect(at(B).content).toBe('older\n\nwords')
	const twice = moveDraft(A, B, words, once) // the same one again: not twice the words
	expect(at(B).content).toBe('older\n\nwords')
	const third = moveDraft(A, C, words, twice)
	expect([at(B), at(C).content]).toEqual([{ content: 'older' }, 'words'])
	expect(moveDraft(A, A, words, third)).toBeNull() // back to its own
	expect([at(B), at(C)]).toEqual([{ content: 'older' }, {}])
})
