import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { cardOpener, forget, personCard, remember, type PersonCard } from './person-card.ts'

const ann: PersonCard = { handle: 'ann', displayName: 'Ann Example', avatar: null, bio: '', link: null, verified: false, place: '', following: false }
const fetched = vi.fn(async (url: string) => (url === '/u/ann/card.json' || url === '/u/tom/card.json' ? Response.json(ann) : Response.json({}, { status: 404 })))

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal('fetch', fetched)
	fetched.mockClear()
	forget()
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

const opener = () => {
	const show = vi.fn(), hide = vi.fn()
	return { show, hide, ...cardOpener(show, hide) }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

test('two names of one person ask once, until the page changes', async () => {
	const [a, b] = [opener(), opener()]
	a.ask('ann', 0)
	await pass(0)
	b.ask('ann', 0)
	await pass(0)
	expect(b.show).toHaveBeenCalledWith(ann)
	expect(fetched).toHaveBeenCalledTimes(1)
	forget()
	await personCard('ann')
	expect(fetched).toHaveBeenCalledTimes(2)
})

test('a remembered Follow is what the next name shows', async () => {
	await personCard('ann')
	remember({ ...ann, following: true })
	expect((await personCard('ann'))?.following).toBe(true)
	expect(fetched).toHaveBeenCalledTimes(1)
})

test('nobody there: nothing shown and not asked again; core down: asked again next time', async () => {
	const a = opener(), failed = vi.fn()
	a.ask('gone', 0, failed)
	await pass(0)
	expect(a.show).not.toHaveBeenCalled()
	expect(failed).toHaveBeenCalledOnce()
	await personCard('gone')
	expect(fetched).toHaveBeenCalledTimes(1)

	fetched.mockResolvedValueOnce(Response.json({}, { status: 503 }))
	expect(await personCard('ann')).toBeNull()
	fetched.mockRejectedValueOnce(new TypeError('offline'))
	expect(await personCard('ann')).toBeNull()
	expect(await personCard('ann')).toEqual(ann)
})

test('leaving before the wait is over, or while it loads, shows nothing', async () => {
	const a = opener()
	a.ask('ann', 300)
	await pass(299)
	a.leave()
	await pass(1000)
	expect(fetched).not.toHaveBeenCalled()

	let answer!: (r: Response) => void
	fetched.mockReturnValueOnce(new Promise((r) => (answer = r)))
	a.ask('ann', 300)
	await pass(300)
	a.leave()
	answer(Response.json(ann))
	await pass(1000)
	expect(a.show).not.toHaveBeenCalled()
})

test('leaving an open card closes it after a moment; going from the name to the card does not', async () => {
	const a = opener()
	a.ask('ann', 0)
	await pass(0)
	a.leave()
	await pass(100)
	a.ask('ann', 300) // back on the name, or on the card
	await pass(1000)
	expect(a.hide).not.toHaveBeenCalled()
	expect(a.show).toHaveBeenCalledOnce()
	a.leave()
	await pass(1000)
	expect(a.hide).toHaveBeenCalledOnce()
})

test('another name closes the open card, and close() closes at once and once', async () => {
	const [a, b] = [opener(), opener()]
	a.ask('ann', 0)
	await pass(0)
	b.ask('tom', 0)
	await pass(0)
	expect(a.hide).toHaveBeenCalledOnce()
	expect(b.show).toHaveBeenCalledOnce()
	b.close()
	b.close()
	expect(b.hide).toHaveBeenCalledOnce()
	expect(a.hide).toHaveBeenCalledOnce()
})
