import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import Answered from './Answered.svelte'
import type { Answered as Whom } from './types'

const jane: Whom = { name: 'Jane', from: 'web', handle: null, site: 'jane.example', picture: null, person: true, text: 'the first words', url: 'https://jane.example/1', gone: false }
const show = (props: object) => render(Answered, { props: { answered: jane, ...props } }).body.replace(/<!--.*?-->/g, '')
const words = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

test('name, place, first words, and the way there; what began the conversation above it', () => {
	const body = show({ start: { name: 'Fern Blog', text: 'Long ago', url: '/post/p0' } })
	expect(words(body)).toBe('In the conversation of Fern Blog : Long ago J In reply to Jane on jane.example the first words')
	for (const href of ['"/post/p0"', '"https://jane.example/1" rel="nofollow noopener"']) expect(body).toContain(`href=${href}`)
	expect(body).not.toContain('h-cite')
})

test('everywhere the same: a member, Mastodon, the reader, a post without text, one that is gone', () => {
	expect(words(show({ answered: { ...jane, from: null, handle: '@ann', site: null, url: '/post/p1', text: '' } }))).toContain('Jane @ann a post without text')
	expect(words(show({ answered: { ...jane, from: 'mastodon', handle: '@jane@m.example', site: null } }))).toContain('Jane @jane@m.example on Mastodon')
	expect(words(show({ answered: { ...jane, text: '' } }))).toContain('Jane on jane.example jane.example/1')
	expect(words(show({ answered: { ...jane, name: 'jane.example' } }))).not.toContain('on jane.example') // a page without a name has that of its site
	expect(words(show({ you: true }))).toBe('J In reply to You the first words')
	expect(words(show({ you: true, said: 'Your post:' }))).toBe('J Your post: You the first words') // where nobody replied
	for (const line of [true, false]) expect(words(show({ line, answered: { ...jane, name: '', text: '', url: null, gone: true }, address: 'https://x.example/' }))).toMatch(/to a post that is no longer here$/)
})

test('strangers\' words are text, and only web addresses and paths are links', () => {
	expect(show({ line: true, start: { name: 'x', text: 'Long ago', url: '/post/p0' } })).not.toContain('Long ago')
	for (const line of [true, false]) {
		const body = show({ line, start: { name: '<b>s</b>', text: '<i>t</i>', url: 'javascript:alert(1)' }, answered: { ...jane, name: '<b>n</b>', text: '<img src=x>', url: 'javascript:alert(2)' } })
		expect(body).not.toMatch(/<b>|<i>|<img|javascript:/)
		expect(body).toContain('&lt;b>n&lt;/b>')
	}
})

test('for other sites it is the in-reply-to, with the address the webmention names, the author and the words', () => {
	for (const line of [true, false]) {
		const body = show({ line, address: 'https://jane.example/1?a=b' })
		expect(body).toMatch(/class="[^"]*u-in-reply-to h-cite/)
		expect(body).toMatch(/class="u-url[^"]*" href="https:\/\/jane\.example\/1\?a=b" hidden/)
		expect(body).toMatch(/p-author h-card[^>]*><strong class="p-name[^"]*">Jane</)
		expect(body).toMatch(line ? /<data class="p-content" value="the first words"[^>]*hidden/ : /p-content[^>]*>the first words</)
	}
})
