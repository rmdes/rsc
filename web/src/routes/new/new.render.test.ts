import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
const MEMBER = { isAnonymous: false }
const { default: Page } = await import('./+page.svelte')
const { default: PageCard } = await import('#lib/PageCard.svelte')

const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving', summary: 'Ten years', author: { name: 'Jane', url: 'https://jane.example/' }, authorPhoto: true, picture: true }
const read = { kind: 'card', card, authorPhoto: 'data:image/jpeg;base64,QQ==', picture: 'data:image/jpeg;base64,Qg==' }
const page = (data: object, form: unknown = null) =>
	render(Page, { props: { data: { type: 'reply', me: MEMBER, site: { name: 'RSC' }, origin: 'http://web.test', who: 'member', to: '', looked: null, ...data }, form } } as never).body.replace(/<!--.*?-->/g, '')
const fields = (html: string) => [...html.matchAll(/<(?:input|textarea)[^>]* name="([^"]+)"/g)].map((m) => m[1])
const cardOf = (props: object) => render(PageCard, { props: { url: card.url, ...props } }).body.replace(/<!--.*?-->/g, '')

test('the address field has a label and what was given, and asks for a real page load', () => {
	const html = page({ to: 'https://jane.example/"x"' })
	expect(html).toMatch(/<label for="to"[^>]*>Address of the page<\/label>/)
	expect(html).toMatch(/<input id="to" name="to"[^>]* value="https:\/\/jane\.example\/&quot;x&quot;"/)
	expect(html).toMatch(/<form method="GET" action="\/new" data-sveltekit-reload/)
	expect(html).not.toContain('Reply on RSC') // JavaScript only
})

test('a refused address says why, tied to the field', () => {
	const html = page({ to: 'x', looked: { kind: 'refused', why: 'That is not a web address.' } })
	const id = /<p id="([^"]+)"[^>]*role="alert"[^>]*>That is not a web address\./.exec(html)?.[1]
	expect(id).toBeTruthy()
	expect(html).toMatch(new RegExp(`<input id="to"[^>]*aria-describedby="[^"]*\\b${id}\\b`))
	expect(html).not.toContain('Publish reply')
})

test('visitors and guests are told what to do, and have no form', () => {
	const out = page({ who: 'out' })
	expect(out).toMatch(/<a[^>]* href="\/login" target="_blank" rel="noopener"/)
	expect(page({ who: 'guest' })).toContain('href="/register"')
	for (const who of ['out', 'guest']) expect(page({ who })).not.toContain('<form')
})

test('the card, its pictures inside the page, and a form that carries only its id', () => {
	const html = page({ to: 'https://jane.example/moving?a=1&b=2', looked: read })
	expect(html).toMatch(/<strong[^>]*>Jane<\/strong>[\s\S]*jane\.example<\/span>/)
	expect(html).toContain(read.authorPhoto)
	expect(html).toContain(read.picture)
	expect(html).toContain('action="?type=reply&amp;to=https%3A%2F%2Fjane.example%2Fmoving%3Fa%3D1%26b%3D2&amp;/publish"')
	expect(fields(html)).toEqual(['type', 'card', 'content'])
	expect(html).toContain('If jane.example takes webmentions')
})

test('a page that could not be read: why, its address, and a form with it', () => {
	const html = page({ to: 'https://jane.example/x', looked: { kind: 'bare', url: 'https://jane.example/x', why: 'There is no page at that address.' } })
	expect(html).toContain('There is no page at that address. You can still publish: the address is shown.')
	expect(html).toMatch(/<a[^>]* href="https:\/\/jane\.example\/x"[^>]*>jane\.example\/x<\/a>/)
	expect(html).not.toContain('read this page once')
	expect(fields(html)).toEqual(['type', 'url', 'content'])
})

test('after an error the text is there again, also when there is no form to put it in', () => {
	const form = { error: 'No.', title: '', content: 'My <b>words', again: false }
	const again = page({ looked: read }, form)
	expect(again).toMatch(/<p id="new-error"[^>]*role="alert"[^>]*>No\./)
	expect(again).toMatch(/<textarea[^>]*name="content"[^>]*>My &lt;b>words<\/textarea>/)
	for (const o of [{ looked: { kind: 'refused', why: 'x' } }, { who: 'out' }, { who: 'down' }, { looked: { kind: 'post', id: 'p1' } }]) {
		const html = page(o, form)
		expect(html).toMatch(/<textarea[^>]*readonly[^>]*>My &lt;b>words<\/textarea>/)
		expect(html).toContain(form.error)
	}
})

test('the editor is named, and tied to the error while there is one', () => {
	const area = (form: unknown) => /<textarea[^>]*name="content"[^>]*>/.exec(page({ looked: read }, form))![0]
	expect(area(null)).toContain('aria-labelledby="')
	expect(area(null)).not.toContain('aria-describedby')
	expect(area({ error: 'No.', content: 'x', again: false })).toContain('aria-describedby="new-error"')
})

test('a card that is gone: what to do next depends on what was read now', () => {
	const form = { error: 'That page has to be read again.', content: 'x', again: true }
	expect(page({ looked: read }, form)).toContain('That page has to be read again. Look at the card, then publish.')
	expect(page({ looked: { kind: 'bare', url: 'https://jane.example/x', why: 'Too slow.' } }, form)).toContain('That page has to be read again. You can still publish: the address is shown.')
	expect(page({ looked: { kind: 'refused', why: 'x' } }, form)).toMatch(/has to be read again\.\s*</)
})

test('a page that has become a post here: the way to its reply form', () => {
	const html = page({ looked: { kind: 'post', id: 'a/b' } }, { error: 'No.', content: 'x', again: false })
	expect(html).toContain('href="/post/a%2Fb#reply"')
	expect(html).not.toContain('Publish reply')
})

test('without an answer from the server nobody is told to log in', () => {
	const html = page({ who: 'down', to: 'https://jane.example/' })
	expect(html).toContain('The server could not be reached.')
	expect(html).toContain('href="/new?type=reply&amp;to=https%3A%2F%2Fjane.example%2F"')
	expect(html).not.toContain('Log in')
})

test('a stranger\'s words stay text, and only web addresses become links', () => {
	const html = cardOf({ mf: true, card: { ...card, title: '<img src=x onerror=alert(1)>', summary: '**b** <script>x</script>', author: { name: '<b>Jane</b>', url: 'javascript:alert(1)' } } })
	expect(html).not.toMatch(/<script|<b>|onerror=alert\(1\)>(?!<)|javascript:/)
	expect(html).toContain('&lt;img src=x')
	expect(html).toContain('**b**')
})

test('the pictures of a published card come from their own addresses', () => {
	const html = cardOf({ card })
	expect(html).toContain('src="/page-card/c1/author.jpg"')
	expect(html).toContain('src="/page-card/c1/picture.jpg"')
	expect(cardOf({ card: { ...card, authorPhoto: false, picture: false } })).not.toContain('<img')
})

test('marked up only where asked; a note without a title shows its text once', () => {
	expect(cardOf({ card })).not.toMatch(/u-|p-|h-c/)
	expect(cardOf({ card, mf: true })).toMatch(/u-in-reply-to h-cite[\s\S]*p-author h-card[\s\S]*u-url p-name/)
	const note = cardOf({ card: { ...card, title: null }, mf: true })
	expect(note.match(/Ten years/g)).toHaveLength(1)
	expect(cardOf({ mf: true })).toMatch(/<a class="u-url p-name[^"]*" href="https:\/\/jane\.example\/moving" rel="nofollow noopener">jane\.example\/moving<\/a>/)
})

test('the type is picked first: links, and each type has its own fields', () => {
	const html = page({ type: 'note', me: { ...MEMBER, pictures: { perPost: 4, maxMb: 10 } } })
	expect([...html.matchAll(/<a href="\/new\?type=(\w+)"/g)].map((m) => m[1])).toEqual(['note', 'article', 'photo', 'reply', 'quote', 'event', 'rsvp', 'repost', 'like', 'bookmark'])
	expect(html).toMatch(/--in-a-row: ?5/)
	expect(html).toMatch(/<a href="\/new\?type=note" aria-current="true"/)
	expect(fields(page({ type: 'article' }))).toEqual(['type', 'title', 'content'])
	expect(fields(page({ type: 'event' }))).toEqual(['type', 'title', 'day', 'time', 'endDay', 'endTime', 'zone', 'endZone', 'place', 'content'])
	expect(page({ type: 'event' })).toContain('>Name</label>')
	expect(page({ type: 'like' })).toContain('Address of the page')
	expect(fields(page({ type: 'like', looked: { kind: 'post', id: 'p1' } }))).toEqual(['type', 'post', 'content'])
	// Guests write, and answer nobody elsewhere; who waits may only answer.
	const types = (me: object | null) => [...page({ type: 'note', me }).matchAll(/href="\/new\?type=(\w+)"/g)].map((m) => m[1])
	expect([types(null), types({ isAnonymous: true })]).toEqual([['note', 'article'], ['note', 'article']])
	expect(types({ isAnonymous: false, isWaiting: true })).toEqual(['note', 'article', 'reply'])
	expect(page({ type: 'note', me: null, mustLogInToPost: true })).not.toContain('<form')
	expect(page({ type: 'bookmark' }, { error: 'You have a bookmark of that already.', title: '', content: 'x', again: false, had: 'a/b' })).toContain('href="/post/a%2Fb"')
})

test('a reply to an event offers the four answers, which belong to its form; other types do not', () => {
	const looked = { ...read, card: { ...card, event: { start: '2099-01-23T10:00', end: null, place: 'Quay' } } }
	const html = page({ to: card.url, looked })
	expect([...html.matchAll(/<input[^>]*type="radio" name="answer" value="(\w+)" form="new-form"/g)].map((m) => m[1])).toEqual(['yes', 'interested', 'maybe', 'no'])
	expect(html).toContain('<form id="new-form"')
	expect(html).toContain('Moving')
	expect(html).not.toMatch(/<textarea[^>]* required/)
	expect(page({ to: card.url, looked, type: 'like' })).not.toContain('name="answer"')
	expect(page({ to: card.url, looked: { ...looked, card: { ...looked.card, event: { start: '2020-01-23', end: null, place: null } } } })).not.toMatch(/name="(?:answer|event)"/)
})

test('RSVP is a type of its own: the four answers whatever RSC sees at the address', () => {
	const at = (looked: object) => page({ type: 'rsvp', to: card.url, looked })
	const answers = (html: string) => [...html.matchAll(/type="radio" name="answer" value="(\w+)"/g)].length
	const event = (start: string) => ({ ...read, card: { ...card, event: { start, end: null, place: 'Quay' } } })
	for (const looked of [event('2099-01-23'), event('2020-01-23'), read, { kind: 'bare', url: card.url, why: 'No.' }, { kind: 'post', id: 'p1' }]) expect(answers(at(looked)), JSON.stringify(looked)).toBe(4)
	expect(at(read)).toContain('Send answer')
	expect(at({ kind: 'post', id: 'p1' })).toMatch(/<input[^>]*name="post" value="p1"/)
	expect(page({ type: 'rsvp' })).toContain('Address of the event')
	expect(page({ type: 'note' })).toContain('>RSVP<')
})

test('without storage and without JavaScript the page is whole; its form can wait', () => {
	expect(globalThis.indexedDB).toBeUndefined()
	const html = page({ type: 'note' })
	expect(html).toMatch(/<form id="new-form" method="POST" action="\?type=note&amp;\/publish"[^>]* data-waits/)
	expect(html).not.toContain('Drafts (')
})
