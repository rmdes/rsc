import { expect, test } from 'vitest'
import { linkMentions } from '@rsc/render/src/mentions.ts'
import { nameEnd, tokenAt } from './mention-token.ts'

// `|` is the caret.
const at = (marked: string) => tokenAt(marked.replace('|', ''), marked.indexOf('|'))

test.each([
	['@p|', { start: 0, q: 'p' }],
	['Hi @paul|', { start: 3, q: 'paul' }],
	['(@Paul-2|)', { start: 1, q: 'Paul-2' }],
	['**@paul|', { start: 2, q: 'paul' }],
	['🙂@paul|', { start: 2, q: 'paul' }],
	['@pa|ul', { start: 0, q: 'pa' }], // only what is before the caret
	['one\n@élo|', { start: 4, q: 'élo' }], // names have letters that handles have not
	[`@${'a'.repeat(64)}|`, { start: 0, q: 'a'.repeat(64) }]
])('%j is a name', (text, token) => expect(at(text)).toEqual(token))

test.each(['|', '@|', '|@paul', '@-|', '@paul |', '@paul, |', 'me@paul|', 'é@paul|', '@@paul|', '@paul@site|', '@paul.co|', '\\@paul|', 'https://x.example/@paul|', '!@paul|', `@${'a'.repeat(65)}|`])(
	'%j is none',
	(text) => expect(at(text)).toBeNull()
)

test('what may stand before a name is what saving allows', () => {
	for (const before of ['', ' ', '\n', '(', '[', '*', '_', '~', '"', "'", ',', ':', ';', '?', '=', '#', '>', '🙂', '。', 'a', 'Z', '7', 'é', '語', '\u0301', '@', '.', '/', '\\', '^', '!', '-']) {
		const text = `${before}@paul`
		expect([before, tokenAt(text, text.length) !== null]).toEqual([before, linkMentions(text, () => 'https://rsc.example/u/paul') !== text])
	}
})

test.each([
	['Hi @pa| there', 'paul', 'Hi @paul ', 'there'],
	['Hi @pa|ul there', 'paul', 'Hi @paul ', 'there'], // the whole name stands there already
	['Hi @PA|UL', 'paul', 'Hi @paul ', ''],
	['Hi @pa|ulette', 'paul', 'Hi @paul ', 'ulette'], // the next word is not part of it
	['Hi @pa|ul-2', 'paul', 'Hi @paul ', 'ul-2'],
	['Hi @pa|', 'pauline', 'Hi @pauline ', '']
])('picking for %j replaces the name and no more', (marked, handle, before, after) => {
	const caret = marked.indexOf('|')
	const text = marked.replace('|', '')
	const end = nameEnd(text, 3, caret, handle)
	expect(text.slice(0, 3) + `@${handle} ` + text.slice(end)).toBe(before + after)
})

test('a long text costs nothing', () => {
	const text = '@a'.repeat(500_000)
	const start = performance.now()
	expect(tokenAt(text, text.length)).toBeNull()
	expect(performance.now() - start).toBeLessThan(50)
})
