import { expect, test, vi } from 'vitest'
import { memory, type DraftStore } from '#lib/drafts.ts'
import { take } from './take.ts'

const file = (name: string, size = 3) => new File(['x'.repeat(size)], name, { type: 'image/jpeg' })
async function share(fields: Record<string, string>, files: File[] = [], { store = memory() as Pick<DraftStore, 'put' | 'all'>, smaller = async (f: File): Promise<File | null> => (f.name.startsWith('bad') ? null : new File(['s'], f.name, { type: 'image/jpeg' })) } = {}) {
	const form = new FormData()
	for (const [k, v] of Object.entries(fields)) form.set(k, v)
	for (const f of files) form.append('pictures', f)
	const at = new URL(await take(form, { store, smaller }), 'https://rsc.test')
	return { path: at.pathname, q: Object.fromEntries(at.searchParams), id: at.searchParams.get('draft') ?? '', length: at.href.length }
}
const kept = async (store: DraftStore, id: string) => {
	let pictures: unknown[] = []
	const draft = await store.change(id, (d, all) => ((pictures = all), d))
	return { draft: draft!, pictures: pictures as { file: File; name: string; alt: string }[] }
}

test('photos become a draft of their own, small ones only', async () => {
	const store = memory()
	const one = await share({ title: 'IMG_1.jpg', text: 'The lake\r\nat dawn', url: 'https://a.example/x' }, [file('a.jpg', 9000), file('b.jpg', 9000)], { store })
	expect([one.path, Object.keys(one.q)]).toEqual(['/share', ['draft']])
	const { draft, pictures } = await kept(store, one.id)
	expect(draft).toMatchObject({ type: 'photo', state: 'open', member: '', shared: true, tried: 0, content: 'The lake\nat dawn\nhttps://a.example/x' })
	expect(draft.why).toBeUndefined()
	expect(pictures.map((p) => [p.name, p.alt, p.file.size])).toEqual([['a.jpg', '', 1], ['b.jpg', '', 1]])
	const two = await share({}, [file('c.jpg')], { store })
	expect(two.id).not.toBe(one.id)
	expect(await store.all()).toHaveLength(2)
})
test('an address that the text has already comes once; a long text comes whole', async () => {
	const store = memory(), long = 'word '.repeat(3000).trim()
	const a = await share({ text: 'See https://a.example/x', url: 'https://a.example/x' }, [file('a.jpg')], { store })
	expect((await kept(store, a.id)).draft.content).toBe('See https://a.example/x')
	const b = await share({ text: long }, [file('a.jpg')], { store })
	expect((await kept(store, b.id)).draft.content).toBe(long)
})
test('at most eleven, and what cannot be read is counted', async () => {
	const store = memory(), smaller = vi.fn(async (f: File) => f), many = await share({}, Array.from({ length: 15 }, (_, n) => file(`${n}.jpg`)), { store, smaller })
	expect(smaller).toHaveBeenCalledTimes(11) // the others are not even opened
	expect((await kept(store, many.id)).pictures.map((p) => p.name)).toEqual(Array.from({ length: 11 }, (_, n) => `${n}.jpg`))
	const why = async (...names: string[]) => (await kept(store, (await share({}, names.map((n) => file(n)), { store })).id)).draft.why
	expect(await why('bad.heic', 'a.jpg')).toBe('1 picture could not be read.')
	expect(await why('bad.heic', 'a.jpg', 'bad2.heic')).toBe('2 pictures could not be read.')
})
test('what did not arrive is said, and the words stay', async () => {
	const lost = { shared: '1', lost: '1' }
	expect(await share({}, [file('bad.heic')])).toMatchObject({ path: '/new', q: lost })
	expect((await share({ text: 'The lake' }, [file('bad.heic')])).q).toEqual({ ...lost, text: 'The lake' })
	expect((await share({ text: 'The lake' }, [file('a.jpg')], { store: { all: async () => [], put: async () => { throw new Error('no room') } } })).q).toEqual({ ...lost, text: 'The lake' })
	expect((await share({})).q).toEqual(lost)
	expect((await share({}, [new File([], '')])).q).toEqual(lost) // an empty field
})
test('a page and a text go on as before', async () => {
	expect(await share({ title: 'Ice', text: 'Look https://news.example/ice?a=1&b=2' })).toMatchObject({ path: '/share', q: { url: 'https://news.example/ice?a=1&b=2' } })
	expect(await share({ text: 'Tea & ice' })).toMatchObject({ path: '/new', q: { type: 'note', shared: '1', text: 'Tea & ice' } })
})
test('an address is looked for before anything is cut, and not in what was cut', async () => {
	const far = `${'x'.repeat(2970)} https://news.example/a-long-story-about-ice`
	expect((await share({ text: far })).q).toEqual({ url: 'https://news.example/a-long-story-about-ice' })
	const long = await share({ text: `https://a.example/${'x'.repeat(6000)}` })
	expect([long.path, long.q.type, long.q.cut, long.length < 3200]).toEqual(['/new', 'note', '1', true])
})
test('a site that sends one share after the other does not fill the device', async () => {
	const store = memory()
	for (let n = 0; n < 20; n++) await share({}, [file('a.jpg')], { store })
	expect((await share({ text: 'The lake' }, [file('a.jpg')], { store })).q).toEqual({ shared: '1', lost: '1', text: 'The lake' })
	for (const d of await store.all()) await store.put({ ...d, member: 'u1' }) // as the next page does
	expect((await share({}, [file('a.jpg')], { store })).path).toBe('/share')
})
