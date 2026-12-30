import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { sendPictures } from './server/pictures.ts'

vi.mock('$app/state', () => ({ page: { url: new URL('http://x/') } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))

const { default: PictureFields } = await import('./PictureFields.svelte')
const { default: PostBody } = await import('./PostBody.svelte')

const form = (fields: Record<string, string | File>) => {
	const f = new FormData()
	for (const [k, v] of Object.entries(fields)) f.set(k, v)
	return f
}
const file = (name: string, size = 3) => new File([new Uint8Array(size)], name, { type: 'image/png' })

test('a form without the fields says nothing about pictures; an empty one says none', async () => {
	const f = vi.fn()
	expect(await sendPictures(f, form({ content: 'x' }))).toBeUndefined()
	expect(await sendPictures(f, form({ pictures: '1', 'p0.file': file('', 0), 'p0.alt': 'x' }))).toEqual([])
	expect(f).not.toHaveBeenCalled()
})

test('kept pictures and new ones, in order, without those taken out', async () => {
	let n = 0
	const f = vi.fn(async (..._a: unknown[]) => Response.json({ id: `new${++n}` }, { status: 201 }))
	const sent = await sendPictures(f as unknown as typeof fetch, form({
		pictures: '1', 'p0.id': 'a', 'p0.alt': 'A', 'p1.id': 'b', 'p1.alt': 'B', 'p1.remove': 'on', 'p2.file': file('x.png'), 'p2.alt': 'X', 'p3.file': file('y.png'), 'p3.alt': ''
	}))
	expect(sent).toEqual([{ id: 'a', alt: 'A' }, { id: 'new1', alt: 'X' }, { id: 'new2', alt: '' }])
	expect(String(f.mock.calls[0][0])).toMatch(/\/me\/pictures$/)
})

test('a refused picture stops the post, by name and reason', async () => {
	const f = vi.fn(async () => Response.json({ error: 'that picture is too large: at most 3 MB' }, { status: 413 }))
	await expect(sendPictures(f as unknown as typeof fetch, form({ pictures: '1', 'p0.file': file('hill.png') }))).rejects.toThrow('hill.png: that picture is too large: at most 3 MB')
})

test('without JavaScript: the pictures a post has, and a row for each one more', () => {
	const { body } = render(PictureFields, { props: { limits: { perPost: 3, maxMb: 10 }, had: [{ id: 'a', src: '/pictures/a.jpg', alt: 'Hill "x"' }] } })
	expect(body.match(/type="file"/g)).toHaveLength(2)
	for (const part of ['name="p0.id" value="a"', 'name="p0.remove"', 'name="p1.file"', 'name="p2.alt"', 'name="pictures"']) expect(body).toContain(part)
})

const enc = (url: string, mimeType = 'image/jpeg', title: string | null = null) => ({ url, mimeType, title, sizeBytes: null, durationSeconds: null })
const show = (enclosures: object[], mf = false) => render(PostBody, { props: { post: { content: 'x', contentHtml: '<p>x</p>', enclosures }, mf } } as never).body

test('pictures stand under the text with their words, several side by side, as u-photo', () => {
	const one = show([enc('https://a.test/1.jpg', 'image/jpeg', 'A hill')], true)
	expect(one.indexOf('<img')).toBeGreaterThan(one.indexOf('<p>x</p>'))
	expect(one).toMatch(/<img class="[^"]*u-photo/)
	expect(one).toContain('alt="A hill"')
	expect(one).not.toContain('several')
	const two = show([enc('/pictures/1.jpg'), enc('https://a.test/s.mp3', 'audio/mpeg'), enc('https://a.test/2.jpg')])
	expect(two).toContain('several')
	expect(two).toContain('src="/pictures/1.jpg"')
	expect(two).toContain('<audio')
	expect(two).not.toContain('u-photo')
	expect(show([enc('javascript:alert(1)')])).not.toContain('<img')
})
