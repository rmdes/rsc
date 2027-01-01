import { afterEach, expect, test, vi } from 'vitest'
import { newDraft } from './drafts.ts'
import { drafts } from './drafts.svelte.ts'

afterEach(() => vi.unstubAllGlobals())

// There is no IndexedDB here, as in a browser that refuses it.
test('a browser without the storage: a draft goes out from memory, with its pictures, also after a letter more', async () => {
	const went: FormData[] = []
	vi.stubGlobal('fetch', async (_: string, { body }: { body: FormData }) => {
		went.push(body)
		return went.length > 1 ? Response.json({ ok: true, id: 'p', held: false, location: '/post/p' }) : Response.json({ error: 'no' }, { status: 400 })
	})
	await drafts.begin('u1')
	expect([drafts.works, drafts.list]).toEqual([false, []])
	const d = newDraft('u1', { content: 'a' })
	await drafts.save(d, [{ file: new Blob(['x']), name: 'a.jpg', alt: '' }])
	await drafts.save({ ...d, content: 'ab', state: 'waiting' })
	expect(await drafts.send(d.id)).toMatchObject({ left: { state: 'refused', why: 'no' } })
	await drafts.save({ ...d, content: 'abc', state: 'waiting' })
	expect(await drafts.send(d.id)).toMatchObject({ sent: { id: 'p' } })
	expect(went.map((f) => [f.get('content'), f.has('p0.file')])).toEqual([['ab', true], ['abc', true]])
	expect(await drafts.flush()).toEqual({ sent: [], stopped: false })
})
