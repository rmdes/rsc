import { expect, test } from 'vitest'
import { addressOf, filesIn, isSilent, opensPage, savable, titleIn, withMark } from './rules.ts'

const at = (p: string) => new URL(p, 'https://rsc.test')

test('only what somebody reads', () => {
	for (const p of ['/', '/?tab=local&before=x', '/for-you', '/post/a-b', '/u/ann', '/u/ann/following', '/p/x1', '/tag/rss', '/about']) expect(savable(at(p)), p).toBe(true)
	for (const p of ['/settings', '/settings/website', '/admin', '/login', '/register', '/apps/allow', '/new', '/share?url=x', '/share/done', '/quote?post=1', '/post/a/edit', '/post/a/history', '/post/a/event.ics', '/u/ann/feed.xml', '/api/auth/x', '/accounts', '/offline', '/post/']) expect(savable(at(p)), p).toBe(false)
})
test('only whole pages, no frame in the post of a stranger', () => {
	const opens = (mode: RequestMode, destination: RequestDestination, p = '/post/a') => opensPage({ mode, destination }, at(p))
	expect(opens('navigate', 'document')).toBe(true)
	expect([opens('navigate', 'iframe'), opens('navigate', 'frame'), opens('navigate', 'embed'), opens('navigate', 'object'), opens('cors', ''), opens('no-cors', 'document')]).toEqual(Array(6).fill(false))
	expect(opens('navigate', 'document', '/api/auth/verify-email?token=x')).toBe(false)
})
test('marks of one visit are no other page', () => expect(addressOf(at('/?held=1&tab=local&replied=1&missed=site#x'))).toBe('/?tab=local'))
test('the files of a page, however they are written', () => {
	expect(filesIn('<link href="./_app/immutable/assets/0.a-b.css"><link href="../_app/immutable/chunks/C9_x.js"> import("/_app/immutable/entry/start.1.js") "./_app/immutable/chunks/C9_x.js"'))
		.toEqual(['/_app/immutable/assets/0.a-b.css', '/_app/immutable/chunks/C9_x.js', '/_app/immutable/entry/start.1.js'])
	expect(filesIn('words: /_app/immutable/../../u/ann/feed.xml')).toEqual([])
})
test('no answer', () => {
	expect([502, 503, 504].map((status) => isSilent(new Response('', { status })))).toEqual([true, true, true])
	expect(isSilent(new Response('', { headers: { 'x-rsc-page': 'down' } }))).toBe(true)
	expect([200, 404, 410, 500].map((status) => isSilent(new Response('', { status })))).toEqual([false, false, false, false])
})
test('the time goes into the html tag, and nothing else changes', () =>
	expect(withMark('<!doctype html>\n<html lang="en" data-palette="rsc"><p><html ', '2027-01-01T13:20:00.000Z', 'offline')).toBe('<!doctype html>\n<html data-saved="2027-01-01T13:20:00.000Z" data-why="offline" lang="en" data-palette="rsc"><p><html '))
test('the title as it is read', () => expect([titleIn('<title>\n Q&amp;A &lt;b> · RSC</title><title>x</title>'), titleIn('<p>')]).toEqual(['Q&A <b> · RSC', '']))
