import { expect, test } from 'vitest'
import { sanitize } from '@rsc/render/src/render.ts'
import { cardPicture, excerpt, firstPicture, isLong, linkCard, pieces } from './excerpt.ts'
import type { TimelineEntry } from './types.ts'

const enclosure = (url: string, mimeType: string | null = 'image/jpeg') => ({ url, mimeType, title: null, sizeBytes: null, durationSeconds: null })

test('a megabyte of brackets costs no time and stays short', () => {
	for (const evil of ['<'.repeat(1_000_000), '<img '.repeat(200_000), '<img src="https://'.repeat(60_000), '<a '.repeat(300_000), `<img alt="${'<img '.repeat(200_000)}" src="http://a.example/1.jpg">`]) {
		// contentHtml is always the sanitizer's, which leaves no bracket open.
		for (const post of [{ content: evil }, { content: '', contentHtml: sanitize(evil) }]) {
			const start = performance.now()
			expect(excerpt(post).length).toBeLessThanOrEqual(600)
			isLong(post)
			firstPicture(post)
			expect(performance.now() - start, evil.slice(0, 20)).toBeLessThan(1000)
			const again = performance.now()
			expect(pieces(post).map((w) => w.text).join('').length).toBeLessThanOrEqual(600)
			expect(performance.now() - again, evil.slice(0, 20)).toBeLessThan(1000)
		}
	}
})

test('the words are plain text, from the HTML if there is any', () => {
	expect(excerpt({ content: 'x', contentHtml: '<p>One <b>two</b> &amp; three</p>' })).toBe('One two & three')
	expect(excerpt({ content: '<p>only this</p>' })).toBe('only this')
	expect(excerpt({ content: 'x', contentHtml: '' })).toBe('') // everything was sanitized away
})

test('the words of a card keep their links', () => {
	const of = (contentHtml: string) => pieces({ content: 'x', contentHtml })
	expect(of('<p>Get it for <b>Chrome</b> <a href="https://a.example/?x=1&amp;y=2" rel="noreferrer">here</a> and <a href="/u/ann" rel="noreferrer"><em>@ann</em></a>.</p><p>Bye</p>')).toEqual([
		{ text: 'Get it for Chrome ' }, { text: 'here', href: 'https://a.example/?x=1&y=2' }, { text: ' and ' }, { text: '@ann', href: '/u/ann' }, { text: '. Bye ' }
	])
	for (const bad of ['javascript:alert(1)', '//evil.example/', '/\\evil.example/', 'data:text/html,x', '']) expect(of(`<a href="${bad}">x</a>`), bad).toEqual([{ text: 'x' }])
	expect(of('')).toEqual([])
	// Without the sanitizer's HTML there is only text.
	expect(pieces({ content: '<a href="https://a.example/">a</a> b' })).toEqual([{ text: 'a' }, { text: ' b' }])
	// The same words as the plain ones, and as many.
	const long = `<p>${'word <a href="https://a.example/">link</a> '.repeat(200)}</p>`
	expect(pieces({ content: '', contentHtml: long }).map((w) => w.text).join('')).toBe(excerpt({ content: '', contentHtml: long }))
})

test('a picture in the text only by https, its address as the browser would read it', () => {
	const inText = (src: string) => firstPicture({ contentHtml: `<p>a</p><img alt="b" src="${src}">` })
	expect(inText('https://a.example/p.jpg?w=1&amp;h=2')).toBe('https://a.example/p.jpg?w=1&h=2')
	for (const src of ['javascript:alert(1)', 'http://a.example/p.jpg', 'data:image/png;base64,AA', '//a.example/p.jpg', '/admin', 'javascript:&quot;https://a.example/']) expect(inText(src), src).toBeNull()
	expect(firstPicture({})).toBeNull()
})

test('an attached picture goes first, by https or of this site; sound and video are none', () => {
	const contentHtml = '<img src="https://a.example/text.jpg">'
	expect(firstPicture({ contentHtml, enclosures: [enclosure('https://a.example/s.mp3', 'audio/mpeg'), enclosure('https://a.example/1.jpg')] })).toBe('https://a.example/1.jpg')
	expect(firstPicture({ enclosures: [enclosure('/pictures/1.jpg')] })).toBe('/pictures/1.jpg')
	for (const url of ['http://a.example/1.jpg', 'javascript:alert(1)', '/admin/1.jpg']) expect(firstPicture({ contentHtml, enclosures: [enclosure(url)] }), url).toBe('https://a.example/text.jpg')
})

test('long: many words, or something high', () => {
	expect(isLong({ content: 'word '.repeat(20) })).toBe(false)
	expect(isLong({ content: 'word '.repeat(200) })).toBe(true)
	for (const contentHtml of ['<img src="https://a.example/1.jpg">', '<pre>x</pre>', '<table></table>']) expect(isLong({ content: '', contentHtml })).toBe(true)
})

test('a card only to the web, and only for who wants them; its picture only by https', () => {
	const card = { kind: 'link', url: 'https://a.example/', site: 'a.example', title: 'A', summary: null, picture: 'https://a.example/1.jpg' } as const
	const post = { source: 'local', linkCard: card } as unknown as TimelineEntry
	expect(linkCard(post, null)).toEqual(card)
	expect(linkCard(post, { linkCards: false })).toBeNull()
	expect(linkCard({ ...post, linkCard: { ...card, url: 'javascript:alert(1)' } }, null)).toBeNull()
	expect(cardPicture(card)).toBe(card.picture)
	for (const picture of [null, 'http://a.example/1.jpg', 'javascript:alert(1)']) expect(cardPicture({ ...card, picture })).toBeNull()
})
