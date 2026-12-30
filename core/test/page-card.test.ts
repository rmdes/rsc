import { test, expect } from 'vitest'
import { readCard } from '../src/domain/page-card.ts'
import { readPageCard } from '../src/domain/read-page.ts'

const PAGE = 'https://jane.example/2026/move'
const JANE = '<span class="p-author h-card"><a class="u-url p-name" href="/">Jane Doe</a><img class="u-photo" src="/me.jpg" alt=""></span>'
const og = '<meta property="og:title" content="OG title"><meta property="og:description" content="OG text"><meta property="og:image" content="/og.jpg">'
const entry = (inner: string, head = '') => `<head><title>Tab title</title>${head}</head><body><article class="h-entry">${inner}</article></body>`

test('an entry with a title, its author, summary and picture', () => {
  const html = entry(`<h1 class="p-name">Why I moved</h1>${JANE}<a class="u-url" href="${PAGE}"></a>
    <p class="p-summary">Ten years.</p><img class="u-featured" src="/pic.jpg"><div class="e-content">Long text</div>`, og)
  expect(readCard(html, PAGE)).toEqual({
    title: 'Why I moved', summary: 'Ten years.', picture: 'https://jane.example/pic.jpg', oembed: null,
    author: { name: 'Jane Doe', url: 'https://jane.example/', photo: 'https://jane.example/me.jpg' },
  })
})

test('a note has no title: its text is the summary, cut at a word', () => {
  const r = readCard(entry(`${JANE}<p class="e-content p-name">${'word '.repeat(100)}</p>`, og), PAGE)
  expect(r.title).toBeNull()
  expect(r.summary).toMatch(/^word .*word…$/)
  expect([...r.summary!].length).toBeLessThanOrEqual(300)
})

test('tags stand in for what the entry does not say, and for a page without one', () => {
  expect(readCard(entry('<h1 class="p-name">Mine</h1>', og), PAGE)).toMatchObject({ title: 'Mine', summary: 'OG text', picture: 'https://jane.example/og.jpg' })
  expect(readCard(`<head><title>Tab</title>${og}<meta name="author" content="Ann"></head><p>x`, PAGE))
    .toMatchObject({ title: 'OG title', author: { name: 'Ann', url: null, photo: null } })
  expect(readCard('<title> Only  this </title><meta name="description" content="About">', PAGE)).toMatchObject({ title: 'Only this', summary: 'About', author: null, picture: null })
  expect(readCard('<p>nothing', PAGE)).toEqual({ title: null, summary: null, picture: null, author: null, oembed: null })
})

test('the entry of another page is not this one\'s, whatever the query says', () => {
  const list = (url: string) => entry(`<a class="p-name u-url" href="${url}">First post</a>`, og)
  expect(readCard(list('/2026/other'), 'https://jane.example/').title).toBe('OG title')
  expect(readCard(list('/?p=1'), 'https://jane.example/').title).toBe('OG title')
  expect(readCard(list(PAGE), `${PAGE}?utm_source=x`).title).toBe('First post')
  expect(readCard(list(PAGE), `${PAGE}/`).title).toBe('First post')
})

test('a commenter is never named as the author', () => {
  const inside = '<div class="u-comment h-cite"><a class="p-author h-card" href="https://jane.example/2026/move">Jane</a><p class="p-content">Nice</p></div>'
  expect(readCard(entry(`<h1 class="p-name">Mine</h1><div class="e-content">Text</div>${inside}`), PAGE).author).toBeNull()
  expect(readCard(`<title>T</title><div class="h-card"><a class="u-url p-name" href="https://jane.example/">Jane</a></div>`, PAGE).author).toBeNull()
})

test('the page\'s own h-card counts by address or rel=me', () => {
  const card = '<div class="h-card"><a class="p-name u-url u-uid" href="https://jane.example/">Jane Doe</a><a class="u-email" href="mailto:j@x.test">j@x.test</a></div>'
  expect(readCard(`<title>Home</title>${card}`, 'https://jane.example/').author).toMatchObject({ name: 'Jane Doe', url: 'https://jane.example/' })
  expect(readCard(`<title>T</title><a rel="me" href="https://jane.example/">me</a>${card}`, PAGE).author).toMatchObject({ name: 'Jane Doe' })
})

test('pages as WordPress and others make them', () => {
  const old = (href: string, title: string) => `<article class="hentry"><h2 class="entry-title"><a href="${href}" rel="bookmark">${title}</a></h2><div class="entry-content">Text of ${title}</div></article>`
  expect(readCard(`<title>T</title>${og}${old('/1', 'First post')}`, 'https://b.example/').title).toBe('OG title')
  expect(readCard(`<title>T</title>${og}${old('https://b.example/1', 'First post')}`, 'https://b.example/1').title).toBe('First post')
  // a list whose posts have no address
  const bare = '<div class="h-entry"><div class="e-content">One</div></div><div class="h-entry"><div class="e-content">Two</div></div>'
  expect(readCard(`<title>T</title>${og}${bare}`, 'https://b.example/')).toMatchObject({ title: 'OG title', summary: 'OG text' })
  // a title without a class; a lone link that is not the entry's address
  expect(readCard(entry('<h1>Shown title</h1><div class="e-content">Long text</div>', og), PAGE).title).toBe('OG title')
  expect(readCard(entry('<h1 class="p-name">X</h1><div class="e-content">Text</div><a href="/tag/x">x</a>'), PAGE).title).toBe('X')
  // og:title of a note is only its author; an author given on the feed
  expect(readCard(entry(`${JANE}<p class="e-content">Hi</p>`, '<meta property="og:title" content="Jane Doe">'), PAGE)).toMatchObject({ title: null, summary: 'Hi' })
  expect(readCard(`<div class="h-feed">${JANE}<article class="h-entry"><h1 class="p-name">X</h1></article></div>`, PAGE).author?.name).toBe('Jane Doe')
})

test('oEmbed is named only without an entry and an author', () => {
  const link = '<link rel="alternate" type="application/json+oembed" href="https://v.example/oembed?url=x">'
  expect(readCard(`<title>V</title>${link}`, PAGE).oembed).toBe('https://v.example/oembed?url=x')
  expect(readCard(`<title>V</title>${link}<meta name="author" content="Ann">`, PAGE).oembed).toBeNull()
  expect(readCard(entry('<h1 class="p-name">Mine</h1>', link), PAGE).oembed).toBeNull()
  expect(readCard(`<title>V</title>${link.replace('https:', 'javascript:')}`, PAGE).oembed).toBeNull()
})

test('hidden characters go, bad addresses go, and markup is only text', () => {
  const r = readCard(entry('<h1 class="p-name">a\u202Eb &lt;b&gt;x&lt;/b&gt;</h1><img class="u-photo" src="javascript:alert(1)">'), PAGE)
  expect(r.title).toBe('ab <b>x</b>')
  expect(r.picture).toBeNull()
})

test('the job runs in the page thread, and a hostile page is given up', async () => {
  expect((await readPageCard('<title>T</title>', PAGE)).title).toBe('T')
  await expect(readPageCard('<div>'.repeat(300_000), PAGE, { limitMs: 300 })).rejects.toThrow()
})
