import { expect, test } from 'vitest'
import { load as forYou } from './for-you/+page.server.ts'
import { load as person } from './u/[handle]/+page.server.ts'
import { load as following } from './u/[handle]/following/+page.server.ts'
import { load as feeds } from './u/[handle]/feeds/+page.server.ts'
import { load as channels } from './u/[handle]/channels/+page.server.ts'

// A page that says "Can't load this page right now" answers 200. Without the mark the service worker would keep it
// in place of the good one (hooks.server.ts).
test.each([['for you', forYou], ['a person', person], ['following', following], ['feeds', feeds], ['channels', channels]] as [string, (e: never) => Promise<unknown>][])('%s: a page without its posts is marked', async (_, load) => {
	const locals: App.Locals = {}
	const data = await load({
		locals, fetch: async () => new Response('{}', { status: 500 }), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }, params: { handle: 'ann' }, url: new URL('http://x/'),
		parent: async () => ({ me: { user: { handle: 'ann' }, isAnonymous: false }, site: { name: 'RSC', description: '', imageUrl: null } })
	} as never)
	expect([data, locals.down]).toMatchObject([{ coreDown: true }, true])
})
