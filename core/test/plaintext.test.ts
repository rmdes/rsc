import { test, expect } from 'vitest'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'

test('strips tags, keeps text', () => {
	expect(plaintext('<div><a href="https://x.com"><img src="y.jpg" alt="z" /></a></div>Hello <b>world</b>')).toBe(
		'Hello world'
	)
})

test('decodes numeric and common named entities', () => {
	expect(plaintext('I&#8217;ve read &quot;this&quot; &amp; &#x2764; it')).toBe('I’ve read "this" & ❤ it')
})

test('collapses whitespace left by block tags', () => {
	expect(plaintext('<p>one</p>\n<p>two</p>')).toBe('one two')
})

test('plain text passes through untouched', () => {
	expect(plaintext('à lire…malheureusement…')).toBe('à lire…malheureusement…')
})

test('hostile input neither throws nor stalls', () => {
	expect(plaintext('a &#9999999; &#xFFFFFFF; b')).toBe('a \ufffd \ufffd b')
	const start = performance.now()
	plaintext('<!--' + '<'.repeat(200_000))
	expect(performance.now() - start).toBeLessThan(1000) // was 8 s
})

test('an inline tag adds no space, a block tag does', () => {
	expect(plaintext('<a href="x">world</a>, hi')).toBe('world, hi')
	expect(plaintext('<p><span class="k">const</span><STRONG>ant</STRONG><br />next</p><p>two</p>')).toBe('constant next two')
	expect(plaintext('<p>one</p><p>two</p>')).toBe('one two')
})

test('decodeEntities decodes once and leaves tags and spacing alone', () => {
	expect(decodeEntities('Fatiguées d&#x27;être &amp; Lil&#8217; <T>  x')).toBe("Fatiguées d'être & Lil’ <T>  x")
	expect(decodeEntities('AT&T, R&D; &unknown; &amp;lt;')).toBe('AT&T, R&D; &unknown; &lt;')
})
