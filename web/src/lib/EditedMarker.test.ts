import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import EditedMarker from './EditedMarker.svelte'

test('an ordinary edited post links "edited" to its history', () => {
	const { body } = render(EditedMarker, { props: { post: { id: 'p1', editedAt: '2026-08-01T00:00:00.000Z' } } })
	expect(body).toContain('href="/post/p1/history"')
	expect(body).toContain('edited')
})

test('an unedited post renders no "edited" marker', () => {
	const { body } = render(EditedMarker, { props: { post: { id: 'p1' } } })
	expect(body).not.toContain('edited')
})
