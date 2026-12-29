import { test, expect } from 'vitest'
import { mentionOf } from './mention-card.ts'

const of = (textContent: string, href: string) => {
	const { protocol, origin, pathname } = new URL(href)
	return mentionOf({ textContent, protocol, origin, pathname } as HTMLAnchorElement)
}

test('a mention is a link that reads @name and leads to /u/<that name>', () => {
	expect(of('@paul', 'https://rsc.example/u/paul')).toBe('https://rsc.example/u/paul')
	expect(of('@Paul', 'http://rsc.example:8080/u/pAUL')).toBe('http://rsc.example:8080/u/paul')
	expect(of('@' + 'a'.repeat(64), 'https://rsc.example/u/' + 'a'.repeat(64))).not.toBeNull()
})

test.each([
	['@paul', 'https://rsc.example/u/mira'],
	['paul', 'https://rsc.example/u/paul'],
	['@paul ', 'https://rsc.example/u/paul'],
	['see @paul', 'https://rsc.example/u/paul'],
	['@paul', 'https://rsc.example/u/paul/'],
	['@paul', 'https://rsc.example/u/paul/following'],
	['@paul', 'https://rsc.example/x/u/paul'],
	['@paul', 'https://rsc.example/@paul'],
	['@paul', 'ftp://rsc.example/u/paul'],
	['@..', 'https://rsc.example/u/..'],
	['@' + 'a'.repeat(65), 'https://rsc.example/u/' + 'a'.repeat(65)],
	['@', 'https://rsc.example/u/']
])('%j to %s is no mention', (text, href) => expect(of(text, href)).toBeNull())
