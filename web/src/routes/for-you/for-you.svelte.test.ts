// @vitest-environment client
import { body } from '../../../test/tiny-dom.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { expect, test, vi } from 'vitest'

// Approving is no navigation: what moved into the page must still count as seen.
const invalidate = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/for-you'), data: {} } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ afterNavigate: () => {}, beforeNavigate: () => {}, goto: async () => {}, invalidateAll: async () => {}, invalidate }))
const { default: Page } = await import('./+page.svelte')

test('after an answer that worked the page counts as seen, also if its data comes later; each time once, after a refusal not', async () => {
	const sent: string[] = []
	vi.stubGlobal('fetch', async (_to: string, init: { body: FormData }) => (sent.push(String(init.body.get('asOf'))), new Response('{}')))
	const at = (asOf: string, unseen: boolean) => ({ site: { name: 'RSC' }, me: null, entries: [], nextCursor: null, isFirstPage: true, asOf, since: '1', unseen, waits: null })
	const props = $state({ data: at('1', false), form: null as object | null })
	const app = mount(Page, { target: body as never, props: props as never })
	const say = async (data: object, form: object | null) => { Object.assign(props, { data, form }); flushSync(); await tick(); await new Promise((r) => setTimeout(r)) }
	await say(at('2', true), { at: 'list', id: 'w1', done: 'Shown.' })
	expect(sent).toEqual(['2'])
	expect(invalidate).toHaveBeenCalledWith('app:me')
	await say(at('2', true), props.form) // the same page again
	expect(sent).toEqual(['2'])
	// Two in quick succession: the answer is there before the page with the second one.
	await say(at('2', true), { at: 'list', id: 'w2', done: 'Shown.' })
	expect(sent).toEqual(['2'])
	await say(at('3', true), props.form)
	expect(sent).toEqual(['2', '3'])
	await say(at('3', true), { at: 'list', id: 'w1', error: 'No.' })
	await say(at('4', true), { at: 'list', id: 'w1', error: 'No.' })
	await say(at('4', true), { there: { at: 'list', error: 'No.' } })
	expect(sent).toEqual(['2', '3'])
	await say(at('5', true), { there: { at: 'list', done: 'Shown.' } })
	expect(sent).toEqual(['2', '3', '5'])
	await unmount(app)
})
