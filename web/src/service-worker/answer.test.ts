import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { answer } from './answer.ts'

const html = (text: string) => new Response(`<html><p>${text}`, { headers: { 'x-rsc-at': '2027-01-01T13:20:00.000Z' } })
const never = () => new Promise<never>(() => {}), later = <T>(ms: number, work: () => T) => new Promise<T>((done, fail) => setTimeout(() => { try { done(work()) } catch (err) { fail(err) } }, ms))
const broken = () => { throw new TypeError('no connection') }
const away = async () => new Response('away')
type Given = Partial<Parameters<typeof answer>[0]>
// What came, and after how many seconds.
async function got(given: Given) {
	const from = Date.now()
	const came = answer({ asked: later(100, () => html('real')), kept: async () => html('kept'), away, online: () => false, ...given })
	const said = came.then(async (res) => [res.status, await res.text(), Math.round((Date.now() - from) / 1000)], (err) => err.message)
	await vi.runAllTimersAsync()
	return said
}
const copy = (why: string) => `<html data-saved="2027-01-01T13:20:00.000Z" data-why="${why}"><p>kept`

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test.each([['has the page', {}], ['has nothing', { kept: async () => undefined }], ['throws', { kept: async () => broken() }], ['hangs', { kept: never }]] as [string, Given][])('the server answers, and the store %s: the answer, at once', async (_, given) => {
	expect(await got(given)).toEqual([200, '<html><p>real', 0])
})
test('no connection: the kept page, and why', async () => {
	const asked = () => later(100, broken)
	expect(await got({ asked: asked() })).toEqual([200, copy('offline'), 0])
	expect(await got({ asked: asked(), online: () => true })).toEqual([200, copy('server'), 0])
})
test.each([['has nothing', async () => undefined, 0], ['throws', async () => broken(), 0], ['hangs', never, 5]] as [string, () => Promise<Response | undefined>, number][])('no connection, and the store %s: the offline page', async (_, kept, after) => {
	expect(await got({ asked: later(100, broken), kept })).toEqual([200, 'away', after])
})
test('a kept page whose words cannot be read is none', async () => {
	const torn = new Response(new ReadableStream({ start: (c) => c.error(new Error('broke off')) }), { headers: { 'x-rsc-at': 'x' } })
	expect(await got({ asked: later(100, broken), kept: async () => torn })).toEqual([200, 'away', 0])
})
test('only a server in between answers: the kept page, else the offline page, else what it says', async () => {
	const asked = () => later(100, () => new Response('bad gateway', { status: 502 }))
	expect(await got({ asked: asked() })).toEqual([200, copy('server'), 0])
	expect(await got({ asked: asked(), kept: async () => undefined })).toEqual([200, 'away', 0])
	expect(await got({ asked: asked(), kept: never })).toEqual([200, 'away', 1])
	expect(await got({ asked: asked(), kept: async () => undefined, away: async () => Response.error() })).toEqual([502, 'bad gateway', 0])
})
test('RSC says itself that it cannot load the page: that stays, without a kept one', async () => {
	const asked = () => later(100, () => new Response('try again shortly', { status: 503, headers: { 'x-rsc-page': 'down' } }))
	expect(await got({ asked: asked() })).toEqual([200, copy('server'), 0])
	expect(await got({ asked: asked(), kept: async () => undefined })).toEqual([503, 'try again shortly', 0])
})
test('a slow server: the kept page after ten seconds, else the answer whenever it comes', async () => {
	const asked = () => later(30_000, () => html('real'))
	expect(await got({ asked: asked() })).toEqual([200, copy('server'), 10])
	expect(await got({ asked: asked(), kept: async () => undefined })).toEqual([200, '<html><p>real', 30])
	expect(await got({ asked: later(30_000, broken), kept: async () => undefined })).toEqual([200, 'away', 30])
})
