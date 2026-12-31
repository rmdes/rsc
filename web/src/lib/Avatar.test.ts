import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import Avatar from './Avatar.svelte'

const html = (avatar?: string | null) => render(Avatar, { props: { author: { id: 'u', handle: 'ann', displayName: ' ann', kind: 'local', avatar } } }).body

test('a picture has its size in the page and no name of its own', () => {
	const img = html('v1')
	for (const part of ['src="/u/ann/avatar.jpg?v=v1"', 'alt=""', 'width="40"', 'height="40"', 'loading="lazy"']) expect(img).toContain(part)
})
test('without a picture: the letter', () => {
	for (const none of [undefined, null]) expect(html(none)).toMatch(/<span class="avatar" style="--hue: ?\d+;?" aria-hidden="true">A<\/span>/)
})
