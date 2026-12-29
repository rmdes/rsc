import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/state', () => ({ page: { url: new URL('http://x/') } }))
vi.mock('$app/env', () => ({ browser: false }))
const { default: AccountMenu } = await import('./AccountMenu.svelte')

const menu = (me: object) => render(AccountMenu, { props: { me: { user: { displayName: 'Ann', handle: 'ann' }, isAnonymous: false, ...me } } }).body.match(/<a href="\/responses">[^<]*<\/a>/)?.[0]

test('members get Responses, with the number waiting; guests do not', () => {
	expect(menu({ waitingResponses: 3 })).toBe('<a href="/responses">Responses (3)</a>')
	expect(menu({ waitingResponses: 0 })).toBe('<a href="/responses">Responses</a>')
	expect(menu({})).toBe('<a href="/responses">Responses</a>')
	expect(menu({ isAnonymous: true, waitingResponses: 3 })).toBeUndefined()
})
