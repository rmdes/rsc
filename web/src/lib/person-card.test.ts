import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { cardOpener, forget, personCard, remember, type PersonCard } from './person-card.ts'

const HERE = 'https://home.example'
const [ANN, TOM, GONE] = ['ann', 'tom', 'gone'].map((h) => `${HERE}/u/${h}`)
const ann: PersonCard = { handle: 'ann', displayName: 'Ann Example', avatar: null, bio: '', link: null, verified: false, place: '', site: null, profile: ANN, source: null, following: false }
const fetched = vi.fn(async (url: string, _init?: RequestInit) => (url === '/u/ann/card.json' || url === '/u/tom/card.json' ? Response.json(ann) : Response.json({}, { status: 404 })))

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal('fetch', fetched)
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('location', new URL(HERE))
	fetched.mockClear()
	forget()
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

const opener = () => {
	const show = vi.fn(), hide = vi.fn(), inside = vi.fn((_: EventTarget | null) => false)
	return { show, hide, inside, ...cardOpener(show, hide, inside) }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

test('two names of one person ask once, until the page changes', async () => {
	const [a, b] = [opener(), opener()]
	a.ask(ANN, 'tap')
	await pass(0)
	b.ask(ANN, 'tap')
	await pass(0)
	expect(b.show).toHaveBeenCalledWith(ann)
	expect(fetched).toHaveBeenCalledTimes(1)
	forget()
	await personCard(ANN)
	expect(fetched).toHaveBeenCalledTimes(2)
})

test('a remembered Follow is what the next name shows', async () => {
	await personCard(ANN)
	remember(ANN, { ...ann, following: true })
	expect((await personCard(ANN))?.following).toBe(true)
	expect(fetched).toHaveBeenCalledTimes(1)
})

test('one handle on two sites is two people', async () => {
	const far = { ...ann, site: 'far.example:8443' }
	fetched.mockResolvedValueOnce(Response.json(ann)).mockResolvedValueOnce(Response.json(far))
	expect(await personCard(ANN)).toEqual(ann)
	expect(await personCard('https://far.example:8443/u/ann')).toEqual(far)
	expect(fetched.mock.calls.map(([url]) => url)).toEqual(['/u/ann/card.json', '/u/ann/card.json?site=far.example%3A8443'])
	forget(ANN) // one, not all
	await personCard('https://far.example:8443/u/ann')
	expect(fetched).toHaveBeenCalledTimes(2)
	await personCard(ANN)
	expect(fetched).toHaveBeenCalledTimes(3)
})

test('nobody there: nothing shown and not asked again; core down: asked again next time', async () => {
	const a = opener(), failed = vi.fn()
	a.ask(GONE, 'tap', failed)
	await pass(0)
	expect(a.show).not.toHaveBeenCalled()
	expect(failed).toHaveBeenCalledOnce()
	await personCard(GONE)
	expect(fetched).toHaveBeenCalledTimes(1)

	fetched.mockResolvedValueOnce(Response.json({}, { status: 503 }))
	expect(await personCard(ANN)).toBeNull()
	fetched.mockRejectedValueOnce(new TypeError('offline'))
	expect(await personCard(ANN)).toBeNull()
	expect(await personCard(ANN)).toEqual(ann)
})

test('leaving before the wait is over, or while it loads, shows nothing', async () => {
	const a = opener()
	a.ask(ANN, 'hover')
	await pass(299)
	a.leave()
	await pass(1000)
	expect(fetched).not.toHaveBeenCalled()

	let answer!: (r: Response) => void
	fetched.mockReturnValueOnce(new Promise((r) => (answer = r)))
	a.ask(ANN, 'hover')
	await pass(300)
	a.leave()
	answer(Response.json(ann))
	await pass(1000)
	expect(a.show).not.toHaveBeenCalled()
})

test('leaving an open card closes it after a moment; going from the name to the card does not', async () => {
	const a = opener()
	a.ask(ANN, 'tap')
	await pass(0)
	a.leave()
	await pass(100)
	a.ask(ANN, 'hover') // back on the name, or on the card
	await pass(1000)
	expect(a.hide).not.toHaveBeenCalled()
	expect(a.show).toHaveBeenCalledOnce()
	a.leave()
	await pass(1000)
	expect(a.hide).toHaveBeenCalledOnce()
})

test('another name closes the open card, and close() closes at once and once', async () => {
	const [a, b] = [opener(), opener()]
	a.ask(ANN, 'tap')
	await pass(0)
	b.ask(TOM, 'tap')
	await pass(0)
	expect(a.hide).toHaveBeenCalledOnce()
	expect(b.show).toHaveBeenCalledOnce()
	b.close()
	b.close()
	expect(b.hide).toHaveBeenCalledOnce()
	expect(a.hide).toHaveBeenCalledOnce()
})

// An answer the test gives when it wants to.
function slow() {
	let answer!: (r: Response) => void
	fetched.mockReturnValueOnce(new Promise((r) => (answer = r)))
	return (r: Response) => answer(r)
}
const down = () => Response.json({}, { status: 503 })

test('a late answer for one name never replaces or closes the next', async () => {
	const [a, b] = [opener(), opener()], failed = vi.fn()
	const answer = slow()
	a.ask(ANN, 'tap', failed)
	await pass(0)
	b.ask(TOM, 'hover')
	answer(Response.json(ann))
	await pass(1000)
	expect(a.show).not.toHaveBeenCalled()
	expect(failed).not.toHaveBeenCalled()
	expect(b.show).toHaveBeenCalledOnce()
	expect(b.hide).not.toHaveBeenCalled()
})

const moves: [string, () => Event][] = [
	['scroll', () => new Event('scroll')],
	['Escape', () => Object.assign(new Event('keydown'), { key: 'Escape' })],
	['a press outside', () => new Event('pointerdown')],
	['focus elsewhere', () => new Event('focusin')],
	['leaving the page', () => new Event('pagehide')]
]
test.each(moves)('%s gives up a card on its way: no card, no link followed; and closes an open one', async (_, event) => {
	for (const response of [Response.json(ann), down()]) {
		const a = opener(), failed = vi.fn(), answer = slow()
		a.ask(ANN, 'tap', failed)
		await pass(0)
		window.dispatchEvent(event())
		answer(response)
		await pass(6000)
		expect(a.show).not.toHaveBeenCalled()
		expect(failed).not.toHaveBeenCalled()
		forget()
	}
	const b = opener()
	b.ask(ANN, 'tap')
	await pass(0)
	expect(b.show).toHaveBeenCalledOnce()
	window.dispatchEvent(event())
	expect(b.hide).toHaveBeenCalledOnce()
})

test('close(), as navigation does, before a failure: the link is not followed', async () => {
	const a = opener(), failed = vi.fn(), answer = slow()
	a.ask(ANN, 'tap', failed)
	await pass(0)
	a.close()
	answer(down())
	await pass(0)
	expect(failed).not.toHaveBeenCalled()
})

test('a press on the name or the card, and another key, change nothing', async () => {
	const a = opener()
	a.inside.mockReturnValue(true)
	a.ask(ANN, 'tap')
	await pass(0)
	for (const e of ['pointerdown', 'focusin', 'keydown']) window.dispatchEvent(new Event(e))
	expect(a.hide).not.toHaveBeenCalled()
})

test('the scroll that brings a focused name into view does not count; a later one does', async () => {
	const a = opener(), answer = slow()
	a.ask(ANN, 'focus')
	window.dispatchEvent(new Event('scroll'))
	await pass(100)
	expect(fetched).toHaveBeenCalledOnce()
	window.dispatchEvent(new Event('scroll'))
	answer(Response.json(ann))
	await pass(0)
	expect(a.show).not.toHaveBeenCalled()
})

test('it listens only while a card is on its way or open', async () => {
	const add = vi.spyOn(window, 'addEventListener')
	const [a, b] = [opener(), opener()]
	expect(add).not.toHaveBeenCalled()
	a.ask(ANN, 'hover')
	expect(add).toHaveBeenCalled()
	const signals = add.mock.calls.map((c) => (c[2] as AddEventListenerOptions).signal!)
	b.ask(TOM, 'hover')
	expect(signals.every((s) => s.aborted)).toBe(true)
	expect(add.mock.calls).toHaveLength(2 * signals.length)
	b.close()
	expect(add.mock.calls.every((c) => (c[2] as AddEventListenerOptions).signal!.aborted)).toBe(true)
})

test('no answer in five seconds is a failure', async () => {
	const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		const c = new AbortController()
		setTimeout(() => c.abort(), ms)
		return c.signal
	})
	fetched.mockImplementationOnce((_, init) => new Promise((_ok, no) => init?.signal?.addEventListener('abort', () => no(new DOMException('late', 'TimeoutError')))))
	const a = opener(), failed = vi.fn()
	a.ask(ANN, 'tap', failed)
	await pass(4900)
	expect(failed).not.toHaveBeenCalled()
	await pass(200)
	expect(failed).toHaveBeenCalledOnce()
	expect(await personCard(ANN)).toEqual(ann) // asked again
	limit.mockRestore()
})
