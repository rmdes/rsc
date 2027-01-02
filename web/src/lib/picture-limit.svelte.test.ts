// @vitest-environment client
import { body } from '../../test/tiny-dom.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DraftPicture } from './drafts.ts'
const { default: PictureFields } = await import('./PictureFields.svelte')

// A draft may have more pictures than the site allows: the service worker makes one of a share without knowing the limit.
type Any = any // eslint-disable-line
let app: Any
beforeEach(() => {
	vi.stubGlobal('DataTransfer', class { files = []; items = { add() {} } })
	vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
})
afterEach(async () => {
	await unmount(app)
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})
async function begin(perPost: number, pictures: number, had = 0) {
	// As NewFields does it: the list that is told fills the very array that was given.
	const start: DraftPicture[] = Array.from({ length: pictures }, (_, n) => ({ file: new File(['x'], `${n}.jpg`, { type: 'image/jpeg' }), name: `${n}.jpg`, alt: '' }))
	const changed = vi.fn((list: DraftPicture[]) => void start.splice(0, start.length, ...list))
	app = mount(PictureFields as Any, { target: body as Any, props: { limits: { perPost, maxMb: 10 }, start, changed, had: Array.from({ length: had }, (_, n) => ({ id: `h${n}`, src: '/x.jpg', alt: '' })) } })
	flushSync()
	await tick()
	return { told: changed.mock.calls.map(([list]) => list.map((p) => p.name)), says: body.find((e) => e.getAttribute('role') === 'status')?.textContent }
}

test('more pictures than one post may have: the first ones stay, the draft is told, and it is said', async () => {
	expect(await begin(4, 6)).toEqual({ told: [['0.jpg', '1.jpg', '2.jpg', '3.jpg']], says: 'At most 4 pictures in one post.' })
})
test('those the post has already count too', async () => {
	expect((await begin(4, 6, 1)).told).toEqual([['0.jpg', '1.jpg', '2.jpg']])
})
test('where pictures are off nothing is taken out of the draft', async () => {
	expect(await begin(0, 6)).toEqual({ told: [], says: 'This site takes no pictures.' })
})
test('as many as may be: nothing is said', async () => {
	expect(await begin(4, 2)).toEqual({ told: [], says: '' })
})
