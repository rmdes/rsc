import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import PostBody from './PostBody.svelte'

test('a post whose HTML was sanitized away shows nothing, never its raw source', () => {
	const { body } = render(PostBody, { props: { post: { content: '<script>steal()</script>', contentHtml: '' } } })
	expect(body).not.toContain('steal')
	expect(render(PostBody, { props: { post: { content: '<p>hi</p>' } } }).body).toContain('hi') // no HTML at all: plain text
})
