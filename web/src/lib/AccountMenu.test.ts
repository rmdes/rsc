import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
vi.mock('$app/env', () => ({ browser: false }))
const { default: AccountMenu } = await import('./AccountMenu.svelte')

const whole = (me: object, accounts?: object[]) => render(AccountMenu, { props: { me: { user: { displayName: 'Ann', handle: 'ann' }, isAnonymous: false, ...me }, accounts } } as never).body.replace(/<!--.*?-->/g, '')
const bob = { id: 'u2', handle: 'bob', displayName: 'Bob', avatar: 'v1' }

test('the other accounts are one click away, and logging out says of what', () => {
	const html = whole({}, [bob, { id: 'u3', handle: null, displayName: 'new@x.test', avatar: null }])
	for (const part of ['Switch to', 'action="/settings/account?/switch"', 'name="id" value="u2"', 'name="to" value="/"', '<strong>Bob</strong>', '@bob', '/u/bob/avatar.jpg?v=v1', 'new@x.test', 'Log out @ann', 'Log out of all accounts']) expect(html).toContain(part)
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

test('name and @name are one link to the profile; not while its owner waits', () => {
	const html = whole({})
	expect(html).toMatch(/<a class="account-self" href="\/u\/ann">[\s\S]*Ann[\s\S]*@ann[\s\S]*?<\/a>/)
	expect(html).toContain('<a href="/u/ann">Profile</a>')
	expect(html).not.toContain('/responses') // in Settings, and in the bar while one waits
	const waiting = whole({ isWaiting: true })
	expect(waiting).toContain('@ann')
	expect(waiting).not.toContain('href="/u/ann"')
})

test('"Install RSC" comes only by script, on a phone', () => {
	expect(whole({})).not.toContain('/settings/install')
})
