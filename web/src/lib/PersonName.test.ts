import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
const { default: PersonName } = await import('./PersonName.svelte')

const html = (props: Record<string, unknown>) => render(PersonName, { props } as never).body.replace(/<!--.*?-->/g, '')

test('the served page has the plain link and nothing else', () => {
	expect(html({ handle: 'ann', class: 'handle', id: 'by-p1' })).toBe('<a class="handle" id="by-p1" href="/u/ann">@ann</a>')
	expect(html({ handle: 'ann', class: ['handle', 'u-url'] })).toBe('<a class="handle u-url" href="/u/ann">@ann</a>')
	expect(html({ handle: 'ann' })).toBe('<a href="/u/ann">@ann</a>')
})

test('a handle is text and one part of the address', () => {
	expect(html({ handle: '"><b>/../x' })).toBe('<a href="/u/%22%3E%3Cb%3E%2F..%2Fx">@"><b>/../x</a>'.replace('@"><b>', '@">&lt;b>'))
})
