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

const whole = (me: object, accounts?: object[]) => render(AccountMenu, { props: { me: { user: { displayName: 'Ann', handle: 'ann' }, isAnonymous: false, ...me }, accounts } } as never).body.replace(/<!--.*?-->/g, '')
const bob = { id: 'u2', handle: 'bob', displayName: 'Bob', avatar: 'v1' }

test('the other accounts are one click away, and logging out says of what', () => {
	const html = whole({}, [bob, { id: 'u3', handle: null, displayName: 'new@x.test', avatar: null }])
	for (const part of ['Switch to', 'action="/accounts?/switch"', 'name="id" value="u2"', 'name="to" value="/"', '<strong>Bob</strong>', '@bob', '/u/bob/avatar.jpg?v=v1', 'new@x.test', 'Log out @ann', 'Log out of all accounts']) expect(html).toContain(part)
	expect(html).not.toContain('Add another account') // three is the most
	expect(whole({}, [bob])).toContain('Add another account')
})

test('with one account: a way to add one, and a plain Log out; guests get neither', () => {
	const html = whole({})
	expect(html).toContain('href="/login">Add another account')
	expect(html).toMatch(/>Log out<\/button>/)
	expect(html).not.toContain('Switch to')
	expect(whole({ isAnonymous: true })).not.toContain('Add another account')
})
