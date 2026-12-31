import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
const { default: PostBody } = await import('./PostBody.svelte')

test('a post whose HTML was sanitized away shows nothing, never its raw source', () => {
	const { body } = render(PostBody, { props: { post: { content: '<script>steal()</script>', contentHtml: '' } } })
	expect(body).not.toContain('steal')
	expect(render(PostBody, { props: { post: { content: '<p>hi</p>' } } }).body).toContain('hi') // no HTML at all: plain text
})

test('a mention is served as the link it is', () => {
	const contentHtml = '<p>Hello <a href="https://rsc.example/u/paul" rel="noreferrer">@paul</a></p>'
	const { body } = render(PostBody, { props: { mf: true, post: { content: '', contentHtml } } })
	expect(body.replace(/<!--.*?-->/g, '').trim()).toBe(`<div class="body e-content" data-sveltekit-preload-data="off">${contentHtml}</div>`)
})
