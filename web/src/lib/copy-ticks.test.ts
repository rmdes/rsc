import { expect, test } from 'vitest'
import { copyTicks } from './copy-ticks.svelte.ts'

const choice = (over = {}) => ({ form: 'f1', member: 'u1', acts: null, networks: [{ network: 'mastodon' as const, address: 'a', ticked: true }, { network: 'bluesky' as const, address: 'b', ticked: false }], ...over })

test('starts with the last choice, and with an id of its own for each form on the page', () => {
	const t = copyTicks(() => choice(), 's1')
	expect([t.form, t.on('mastodon'), t.on('bluesky')]).toEqual(['f1-s1', true, false])
	expect(copyTicks(() => choice(), 's2').form).not.toBe(t.form)
})

test('once the form is out the next one has a new id, or core takes it for the same and makes no copy', () => {
	const t = copyTicks(() => choice(), 's1')
	t.set('mastodon', false)
	t.set('bluesky', true)
	const ids = [t.form]
	for (let n = 0; n < 3; n++) { t.sent(); ids.push(t.form) }
	expect(new Set(ids).size).toBe(4)
	for (const id of ids) expect(id.length).toBeLessThanOrEqual(64)
	expect([t.on('mastodon'), t.on('bluesky')]).toEqual([false, true])
})

test('a draft begins with its own ticks, as far as those networks are connected, and not with what core remembers', () => {
	const on = (start: string[] | null) => copyTicks(() => choice(), 's1', { start: () => start }).list
	expect([on(['bluesky', 'site']), on([]), on(null)]).toEqual([['bluesky'], [], ['mastodon']])
})
