import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

const page = vi.hoisted(() => ({ status: 0, error: { message: '' }, data: { site: { name: 'River' } } }))
vi.mock('$app/state', () => ({ page }))

const { default: ErrorPage } = await import('./+error.svelte')

test.each([
	[404, 'No such conversation.', 'Not found'],
	[410, 'This post was deleted.', 'Not found'],
	[503, 'try again shortly', 'Something went wrong']
])('a %i page: title, message, a way home', (status, message, heading) => {
	Object.assign(page, { status, error: { message } })
	const { head, body } = render(ErrorPage)
	expect(head).toContain(`<title>${heading} — River</title>`)
	expect(body).toContain(`<h1>${heading}</h1>`)
	expect(body).toContain(message)
	expect(body).toContain('href="/"')
})
