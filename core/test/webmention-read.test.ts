import { test, expect } from 'vitest'
import { readResponse, readEndpoint } from '../src/webmentions/read.ts'
import { readPageResponse, readPageEndpoint } from '../src/domain/read-page.ts'

const POST = 'https://rsc.test/post/p1'
const PAGE = 'https://Jane.example./blog/answer'
const html = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`
const entry = (inner: string) => html(`<div class="h-entry">${inner}</div>`)
const read = (body: string) => readResponse(body, PAGE, POST)
const LINK = `<a href="${POST}">the post</a>`
const before = () => Date.now()

test.each([['in-reply-to', 'reply'], ['repost-of', 'repost'], ['like-of', 'like'], ['bookmark-of', 'bookmark']])('u-%s is a %s, plain or as an h-cite', (prop, kind) => {
  expect(read(entry(`<a class="u-${prop}" href="${POST}">x</a>`))?.kind).toBe(kind)
  expect(read(entry(`<div class="u-${prop} h-cite"><a class="u-url" href="${POST}">x</a></div>`))?.kind).toBe(kind)
  expect(read(entry(`<a class="u-${prop} h-cite" href="${POST}">x</a>`))?.kind).toBe(kind)
})

test('a reply that also likes is a reply', () => {
  expect(read(entry(`<a class="u-like-of" href="${POST}">l</a><a class="u-in-reply-to" href="${POST}">r</a>`))?.kind).toBe('reply')
})

test('a whole reply', () => {
  const r = read(entry(`<a class="u-in-reply-to" href="${POST}">re</a>
    <a class="p-author h-card" href="https://jane.example/">Jane Doe</a>
    <time class="dt-published" datetime="2026-01-02T03:04:05+00:00">then</time>
    <a class="u-url" href="https://elsewhere.example/other">permalink</a>
    <div class="e-content"><p>Hello <em>there</em></p></div>`))
  expect(r).toEqual({
    kind: 'reply', page: PAGE, authorName: 'Jane Doe', authorUrl: 'https://jane.example/',
    content: '<p>Hello <em>there</em></p>', publishedAt: '2026-01-02T03:04:05.000Z', picture: null,
  })
})

test('a link only in the text of the entry is a mention by its author', () => {
  expect(read(entry(`<span class="p-author">Jane</span><div class="e-content">see ${LINK}</div>`))).toMatchObject({ kind: 'mention', authorName: 'Jane' })
  expect(read(entry(`<span class="p-author">Jane</span><p>see ${LINK}</p>`))).toMatchObject({ kind: 'mention', authorName: 'Jane' })
})

test('a page without an entry is a mention named after its host', () => {
  const t = before()
  const r = read(html(`<p>see ${LINK}</p>`))!
  expect(r).toMatchObject({ kind: 'mention', page: PAGE, authorName: 'jane.example', authorUrl: '', content: '' })
  expect(Date.parse(r.publishedAt)).toBeGreaterThanOrEqual(t)
})

test.each([
  ['a second entry', `<div class="h-entry"><a class="u-in-reply-to" href="${POST}">r</a></div>`],
  ['outside every entry', LINK],
])('a link in %s, not in the first, is a mention by nobody', (_n, rest) => {
  const first = '<div class="h-entry"><a class="p-author h-card" href="https://jane.example/">Jane</a><div class="e-content">mine</div></div>'
  expect(read(html(first + rest))).toMatchObject({ kind: 'mention', authorName: 'jane.example', authorUrl: '', content: '' })
})

test('one post inside an h-feed is read as itself', () => {
  expect(read(html(`<div class="h-feed"><div class="h-entry"><a class="u-in-reply-to" href="${POST}">r</a><span class="p-author">Jane</span></div></div>`)))
    .toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

// The classic WordPress classes. The installed parser maps no `published` for them.
const wpPost = (inner: string) => `<article class="post hentry"><h1 class="entry-title">Re</h1>
  <span class="author vcard"><a class="url fn n" href="https://jane.example/me">Jane</a></span>
  <time class="entry-date published" datetime="2026-01-02T03:04:05+00:00">then</time>
  <div class="entry-content">${inner}</div></article>`

test.each([
  ['a div', (a: string) => html(`<div id="page" class="hfeed site"><main>${a}</main></div>`)],
  ['the body', (a: string) => `<html><body class="hfeed">${a}</body></html>`],
])('a WordPress post inside hfeed on %s is read as itself', (_n, wrap) => {
  const t = before()
  const r = read(wrap(wpPost(`<p>${LINK}</p>`)))!
  expect(r).toMatchObject({ kind: 'mention', authorName: 'Jane', authorUrl: 'https://jane.example/me', content: `<p>${LINK}</p>` })
  expect(Date.parse(r.publishedAt)).toBeGreaterThanOrEqual(t)
})

test('in a listing only the first entry speaks', () => {
  const first = '<div class="h-entry"><span class="p-author">Jane</span><div class="e-content">other</div></div>'
  const second = `<div class="h-entry"><span class="p-author">Joe</span><a class="u-in-reply-to" href="${POST}">r</a></div>`
  expect(read(html(`<div class="h-feed">${first}${second}</div>`))).toMatchObject({ kind: 'mention', authorName: 'jane.example', authorUrl: '', content: '' })
})

test.each(['h-card', 'h-cite', 'vcard'])('an entry inside another item (%s) is not the page\'s entry', (item) => {
  const inner = `<div class="h-entry"><span class="p-author">Joe</span><a class="u-in-reply-to" href="${POST}">r</a></div>`
  const nobody = { kind: 'mention', authorName: 'jane.example', content: '' }
  expect(read(html(`<div class="${item}">${inner}</div>`))).toMatchObject(nobody)
  expect(read(html(`<div class="h-feed"><div class="${item}">${inner}</div></div>`))).toMatchObject(nobody)
})

const janes = (inner: string) => entry(`<a class="p-author h-card" href="https://jane.example/">Jane</a><div class="e-content">mine</div>${inner}`)
const NOBODY = { kind: 'mention', authorName: 'jane.example', authorUrl: '', content: '' }

test.each(['u-comment', 'p-comment', 'u-like', 'p-like', 'u-repost', 'p-repost'])('a link inside a %s the page shows is not its author\'s', (cls) => {
  expect(read(janes(`<div class="${cls} h-cite"><div class="p-content">${LINK}</div></div>`))).toMatchObject(NOBODY)
  expect(read(janes(`<div class="${cls}">${LINK}</div>`))).toMatchObject(NOBODY)
  expect(read(janes(`<a class="${cls} h-cite" href="${POST}">x</a>`))).toMatchObject(NOBODY)
  expect(read(entry(`<a class="p-author h-card" href="https://jane.example/">Jane</a><div class="e-content"><p class="${cls}">${LINK}</p></div>`))).toMatchObject(NOBODY)
})

test('a comment beside the entry\'s own link changes nothing', () => {
  expect(read(janes(`<a class="u-in-reply-to" href="${POST}">r</a><div class="u-comment h-cite">${LINK}</div>`))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test.each(['h-full', 'h-screen', 'h-auto', 'h-x-wrap'])('%s is styling, not an item', (cls) => {
  const post = `<div class="h-entry"><a class="u-in-reply-to" href="${POST}">r</a><span class="p-author">Jane</span></div>`
  const reply = { kind: 'reply', authorName: 'Jane' }
  expect(read(`<html><body class="${cls}">${post}</body></html>`)).toMatchObject(reply)
  expect(read(html(`<div class="${cls}">${post}</div>`))).toMatchObject(reply)
  expect(read(html(`<div class="h-feed ${cls}"><div class="${cls}">${post}</div></div>`))).toMatchObject(reply)
})

test.each(['item', 'adr', 'geo'])('class="%s" is a wrapper, not an item', (cls) => {
  const post = replyBy('Jane')
  expect(read(html(`<div class="${cls}">${post}</div>`))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
  expect(read(feed(`<div class="${cls}">${post}</div>`))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test('p-author h-full is an author given as text', () => {
  expect(read(entry(`${LINK}<a class="p-author h-full" href="https://other.example/">Jane</a>`))).toMatchObject({ authorName: 'Jane', authorUrl: '' })
})

test('an author with a colon is still a name', () => {
  expect(read(entry(`${LINK}<span class="p-author">By: Jane Doe</span>`))).toMatchObject({ authorName: 'By: Jane Doe', authorUrl: '' })
})

test.each(['javascript:alert(1)', 'data:text/html,x', 'mailto:jane@jane.example'])('the author string %s is no name', (s) => {
  expect(read(entry(`${LINK}<span class="p-author">${s}</span>`))).toMatchObject({ authorName: 'jane.example', authorUrl: '' })
})

test('an <iframe src> counts, in an entry too', () => {
  expect(read(html(`<iframe src="${POST}"></iframe>`))).toMatchObject(NOBODY)
  expect(read(entry(`<span class="p-author">Jane</span><div class="e-content"><iframe src="${POST}"><a href="/x">no</a></iframe></div>`))).toMatchObject({ authorName: 'Jane' })
})

const replyBy = (name: string, cls = 'h-entry') => `<div class="${cls}"><span class="p-author">${name}</span><a class="u-in-reply-to" href="${POST}">r</a></div>`
const otherBy = (name: string, cls = 'h-entry') => `<div class="${cls}"><span class="p-author">${name}</span><div class="e-content">other</div></div>`
const feed = (inner: string) => html(`<div class="h-feed">${inner}</div>`)

test('an entry filed as a property of the feed is found', () => {
  expect(read(feed(replyBy('Jane', 'p-entry h-entry')))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test.each([['p-entry h-entry', 'h-entry'], ['h-entry', 'p-entry h-entry']])('the first entry is first however it is filed: %s, then %s', (one, two) => {
  expect(read(feed(otherBy('Jane', one) + replyBy('Joe', two)))).toMatchObject(NOBODY)
  expect(read(feed(replyBy('Jane', one) + otherBy('Joe', two)))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test('an entry without an author takes the feed\'s', () => {
  const card = '<a class="p-author h-card" href="https://jane.example/">Jane</a>'
  const bare = `<div class="h-entry"><a class="u-in-reply-to" href="${POST}">r</a></div>`
  expect(read(feed(card + bare))).toMatchObject({ kind: 'reply', authorName: 'Jane', authorUrl: 'https://jane.example/' })
  expect(read(feed(card + replyBy('Joe')))).toMatchObject({ authorName: 'Joe', authorUrl: '' })
  expect(read(feed(card + otherBy('Jane') + replyBy('Joe')))).toMatchObject(NOBODY)
})

test('without content the summary is the text, else the title, as plain text', () => {
  const link = `<a class="u-in-reply-to" href="${POST}">r</a>`
  const said = (inner: string) => read(entry(link + inner))?.content
  expect(said('<h1 class="p-name">Title</h1><p class="p-summary">a &lt;b&gt; &amp; c</p>')).toBe('a &lt;b&gt; &amp; c')
  expect(said('<div class="e-summary"><em>short</em></div>')).toBe('short')
  expect(said('<h1 class="p-name">A &lt;title&gt;</h1>')).toBe('A &lt;title&gt;')
  expect(said('<h1 class="p-name">Title</h1><div class="e-content">body</div>')).toBe('body')
})

// The parser splits classes on a single space only.
test.each([
  `<div class="\n  h-entry\n  flex"><span class="p-author">Jane</span><a class="u-in-reply-to" href="${POST}">r</a></div>`,
  `<div class="x\th-entry"><span class="p-author">Jane</span><a class="u-in-reply-to" href="${POST}">r</a></div>`,
  `<div class="h-entry"><span class="p-author">Jane</span><a class="\nu-in-reply-to\n" href="${POST}">r</a></div>`,
  `<div class="h-card\n x"><div class="h-entry"><span class="p-author">Joe</span></div></div><div class="h-entry"><span class="p-author">Jane</span><a class="u-in-reply-to" href="${POST}">r</a></div>`,
])('any white space separates classes: %#', (body) => {
  expect(read(html(body))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test('a property in a comment without an item of its own is not the entry\'s', () => {
  expect(read(janes(`<div class="u-comment"><a class="u-in-reply-to" href="${POST}">r</a></div>`))).toMatchObject(NOBODY)
})

test.each(['p-entry h-entry', 'h-entry url', 'hentry author', 'u-x e-y h-entry'])('in an old hfeed, an entry classed "%s" is found', (cls) => {
  const by = cls.startsWith('hentry') ? 'author' : 'p-author'
  expect(read(`<html><body class="hfeed"><article class="${cls}"><span class="${by}">Jane</span>${LINK}</article></body></html>`)).toMatchObject({ authorName: 'Jane' })
})

const joe = '<div class="h-card"><div id="joe" class="h-entry"><span class="p-author">Joe</span></div></div>'
test.each([
  '<div class="hfeed" itemref="joe"></div>',
  '<div class="hfeed"><a class="include" href="#joe">x</a></div>',
  '<table><tr><td class="hfeed" headers="joe">x</td></tr></table>',
])('an include brings in no other entry: %s', (from) => {
  expect(read(html(from + replyBy('Jane') + joe))).toMatchObject({ kind: 'reply', authorName: 'Jane' })
})

test.each(['hfeed hentry', 'h-feed h-entry'])('an element that is both "%s" is the feed', (cls) => {
  const by = cls.startsWith('h-') ? 'p-author' : 'author'
  const inner = cls.startsWith('h-') ? 'h-entry' : 'hentry'
  expect(read(`<html><body class="${cls}"><article class="${inner}"><span class="${by}">Jane</span>${LINK}</article></body></html>`)).toMatchObject({ authorName: 'Jane' })
})

// Generated pages, and what they should give worked out from how they were built. Each
// entry has an author of its own, so the name tells which one the parser used.
test('walk and parser read the same entry on generated pages', () => {
  let seed = 1
  const rnd = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n }
  const pick = <T,>(list: T[]): T => list[rnd(list.length)]
  interface Node { kind: string; name: string; children: Node[] }
  const KINDS_OF = ['plain', 'feed', 'entry', 'entry', 'card', 'cite', 'comment', 'both', 'link', 'include']
  const CLASS: Record<string, string[]> = {
    plain: ['flex', 'h-full', 'item', 'adr geo', 'h-x-y'], feed: ['h-feed', 'hfeed'], entry: ['h-entry', 'hentry'],
    card: ['h-card', 'vcard'], cite: ['h-cite', 'h-event'], comment: ['u-comment', 'p-like'], both: ['hfeed hentry', 'h-feed h-entry'],
  }
  let n = 0
  const make = (depth: number): Node => {
    const kind = depth > 3 ? 'link' : pick(KINDS_OF)
    return { kind, name: `E${++n}`, children: kind === 'link' || kind === 'include' ? [] : Array.from({ length: rnd(4) }, () => make(depth + 1)) }
  }
  const classes = (list: string[]): string => `class="${pick(['', '\n  ', ' '])}${list.join(' ').split(' ').join(pick([' ', '\n', '\t ', '  ']))}"`
  const write = (node: Node): string => {
    if (node.kind === 'link') return `<a href="${POST}">l</a>`
    if (node.kind === 'include') return pick([`<a class="include" href="#E${1 + rnd(n)}">i</a>`, `<div itemref="E${1 + rnd(n)}"></div>`])
    const own = [pick(CLASS[node.kind])]
    if (node.kind === 'entry') own.push(pick(['', '', 'p-entry', 'url', 'e-x', 'item']))
    const author = node.kind === 'entry' ? `<span class="${own[0] === 'h-entry' ? 'p-author' : 'author'}">${node.name}</span>` : ''
    return `<div id="${node.name}" ${classes(own.filter(Boolean))}>${author}${node.children.map(write).join('')}</div>`
  }
  // The first entry in no item, or directly in a feed that is in none; then, is the link
  // in it, outside what it shows of others?
  const first = (nodes: Node[], inFeed = false): Node | undefined => {
    for (const node of nodes) {
      if (node.kind === 'entry') return node
      const feed = node.kind === 'feed' || node.kind === 'both'
      if (node.kind === 'card' || node.kind === 'cite' || (feed && inFeed)) continue
      const found = first(node.children, inFeed || feed)
      if (found) return found
    }
  }
  const owns = (node: Node): boolean => node.children.some((c) => c.kind === 'link' || (c.kind !== 'comment' && owns(c)))
  let credited = 0, linked = 0
  for (let i = 0; i < 600; i++) {
    n = 0
    const nodes = Array.from({ length: 1 + rnd(4) }, () => make(0))
    const body = html(nodes.map(write).join(''))
    const got = read(body)
    if (!got) continue
    linked++
    const entry = first(nodes)
    const expected = entry && owns(entry) ? entry.name : 'jane.example'
    if (expected !== 'jane.example') credited++
    expect(got.authorName, body).toBe(expected)
  }
  // Both outcomes must be common, or this proves little.
  expect(credited).toBeGreaterThan(50)
  expect(linked - credited).toBeGreaterThan(50)
})

test('author as text, as an address, as a card, missing', () => {
  const by = (author: string) => read(entry(LINK + author))
  expect(by('<span class="p-author">Jane Doe</span>')).toMatchObject({ authorName: 'Jane Doe', authorUrl: '' })
  expect(by('<a class="u-author" href="https://jane.example/me">me</a>')).toMatchObject({ authorName: 'jane.example', authorUrl: 'https://jane.example/me' })
  expect(by('<div class="p-author h-card"><span class="p-name">Jane</span><a class="u-url" href="/about">a</a></div>')).toMatchObject({ authorName: 'Jane', authorUrl: 'https://jane.example./about' })
  expect(by('')).toMatchObject({ authorName: 'jane.example', authorUrl: '' })
})

test.each(['javascript:alert(1)', 'data:text/html,x', 'https://jane:pw@jane.example/', `https://jane.example/${'a'.repeat(2048)}`, 'http://[bad'])('the author address %s is dropped', (href) => {
  expect(read(entry(`${LINK}<a class="p-author h-card" href="${href}">Jane</a>`))).toMatchObject({ authorName: 'Jane', authorUrl: '' })
})

test('long text is cut, and unseen characters leave the name', () => {
  const r = read(entry(`${LINK}<span class="p-author">Ja\u202Ene\u200B ${'😀'.repeat(200)}</span><div class="e-content">${'😀'.repeat(20_100)}</div>`))!
  expect(r.authorName).toBe(`Jane ${'😀'.repeat(95)}`)
  expect([...r.content]).toHaveLength(20_000)
})

test('content given as plain text is not read as HTML', () => {
  expect(read(entry(`${LINK}<p class="p-content">a &lt;img src=x&gt; &amp; b</p>`))?.content).toBe('a &lt;img src=x&gt; &amp; b')
})

test.each(['2999-01-01T00:00:00Z', 'soon', ''])('the date "%s" becomes now', (date) => {
  const t = before()
  const at = Date.parse(read(entry(`${LINK}<time class="dt-published" datetime="${date}">d</time>`))!.publishedAt)
  expect(at).toBeGreaterThanOrEqual(t)
  expect(at).toBeLessThanOrEqual(Date.now())
})

test.each([
  'HTTPS://RSC.TEST/post/p1', `${POST}?x=1`, `${POST}#y`, `  ${POST} `, 'https://user@rsc.test:443/post/p1',
])('%s is a link to the post', (href) => {
  expect(read(html(`<a href="${href}">x</a>`))).not.toBeNull()
})

test.each([
  'https://rsc.test/post/p2', 'https://rsc.test.example/post/p1', 'https://rsc.test/post/p1/more', 'https://rsc.test/post/p1/',
  'https://rsc.test/post/P1', 'http://rsc.test/post/p1', 'https://rsc.test:8443/post/p1', 'https://a.example/?u=https://rsc.test/post/p1',
])('%s is not', (href) => {
  expect(read(html(`<a href="${href}">x</a>`))).toBeNull()
})

test('entities and relative addresses are resolved before comparing', () => {
  expect(readResponse(html('<a href="/post/a&amp;b">x</a>'), 'https://rsc.test/x', 'https://rsc.test/post/a&b')).not.toBeNull()
  expect(readResponse(html('<a href="p1">x</a>'), 'https://rsc.test/post/other', POST)).not.toBeNull()
  expect(read(html('<a href="p1">x</a>', '<base href="https://rsc.test/post/">'))).not.toBeNull()
  expect(read(html('<a href="p1">x</a>'))).toBeNull()
})

test.each([
  ['a comment', `<!-- ${LINK} -->`], ['text', `<p>${POST}</p>`], ['a script', `<script>"${LINK}"</script>`],
  ['a template', `<template>${LINK}</template>`], ['noscript', `<noscript>${LINK}</noscript>`], ['another attribute', `<a title="${POST}" data-href="${POST}">x</a>`],
  ['the base alone', ''],
])('a link in %s does not count', (_n, body) => {
  expect(read(html(body, `<base href="${POST}">`))).toBeNull()
})

test.each([
  `<img src="${POST}">`, `<video src="${POST}"></video>`, `<video poster="${POST}"></video>`, `<q cite="${POST}">q</q>`, `<object data="${POST}"></object>`,
])('%s counts', (body) => {
  expect(read(html(body))).not.toBeNull()
})

test('a <link href> counts', () => {
  expect(read(html('', `<link href="${POST}">`))).not.toBeNull()
})

test('a page the parser would throw on still reads', () => {
  expect(read(entry(`<a class="u-in-reply-to" href="${POST}">r</a><video poster="http://[bad"></video>`))?.kind).toBe('reply')
})

const endpoint = (body: string, head = '') => readEndpoint(html(body, head), 'https://a.example/dir/page?q=1#f')

test('the endpoint is the first <link> or <a> with rel=webmention', () => {
  expect(endpoint('<a rel="webmention" href="/two">x</a>', '<link rel="webmention" href="/one">')).toBe('https://a.example/one')
  expect(endpoint('<a rel="webmention" href="/one">x</a><link rel="webmention" href="/two">')).toBe('https://a.example/one')
  expect(endpoint('<a rel="nofollow WebMention" href="wm?token=1">x</a>')).toBe('https://a.example/dir/wm?token=1')
  expect(endpoint('<a rel="webmention">no href</a><a rel="webmention" href="/two">x</a>')).toBe('https://a.example/two')
  expect(endpoint('<a rel="webmention" href="wm">x</a>', '<base href="/b/">')).toBe('https://a.example/b/wm')
})

test('an empty href is the page itself, whatever the base', () => {
  expect(endpoint('', '<base href="/b/"><link rel="webmention" href="">')).toBe('https://a.example/dir/page?q=1')
})

test.each([
  '<!-- <a rel="webmention" href="/x">x</a> -->', '<template><a rel="webmention" href="/x">x</a></template>',
  '<area rel="webmention" href="/x">', '<a rel="webmentions" href="/x">x</a>',
  '<a rel="webmention" href="javascript:alert(1)">x</a><a rel="webmention" href="/later">x</a>', '',
])('no endpoint in %s', (body) => {
  expect(endpoint(body)).toBeNull()
})

test('both jobs run in the page thread', async () => {
  await expect(readPageResponse(entry(`<a class="u-like-of" href="${POST}">x</a>`), PAGE, POST)).resolves.toMatchObject({ kind: 'like' })
  await expect(readPageResponse(html('nothing'), PAGE, POST)).resolves.toBeNull()
  await expect(readPageEndpoint(html('<a rel="webmention" href="/wm">x</a>'), PAGE)).resolves.toBe('https://jane.example./wm')
})

// The hostile pages of read-page.test.ts.
const nested = html('<div>'.repeat(300_000))
const links = entry(LINK + Array.from({ length: 60_000 }, (_, i) => `<a rel="me" href="/${i}">x</a>`).join(''))

test.each([
  ['a response, deep nesting', () => readPageResponse(nested, PAGE, POST, { limitMs: 100 })],
  ['a response, many links', () => readPageResponse(links, PAGE, POST, { limitMs: 100 })],
  ['an endpoint, deep nesting', () => readPageEndpoint(nested, PAGE, { limitMs: 100 })],
])('a hostile page is given up: %s', async (_n, job) => {
  const started = performance.now()
  await expect(job()).rejects.toThrow('took too long')
  expect(performance.now() - started).toBeLessThan(2000)
})

// How Micro.blog says it: a page with the whole conversation, where every answer replies to its
// first post and names who it is for by a link to their site.
const FIRST = 'https://first.example/2026/start'
const microblog = ({ to = FIRST, at = 'http://rsc.test', shown = LINK } = {}) => html(`
  <div class="post"><div class="post_text e-content p-name">my post</div><cite>${shown}</cite></div>
  <div class="post h-entry post_selected">
    <a href="${to}" class="u-in-reply-to replyto_hidden">In reply to</a>
    <div class="p-author h-card"><a href="/greg" class="u-url"><img src="/greg.jpg" class="u-photo" alt="greg" /></a></div>
    <div class="post_text e-content p-name"><p><a href="${at}">@rsc.test</a> maybe later</p></div>
    <blockquote><cite><a href="${PAGE}" class="u-in-reply-to">embed</a></cite></blockquote>
  </div>`)

test('an answer in the same conversation that names our site is a reply to the post', () => {
  expect(readResponse(microblog(), PAGE, POST, FIRST)).toMatchObject({
    kind: 'reply', authorName: 'greg', authorUrl: 'https://jane.example./greg', content: '<p><a href="http://rsc.test">@rsc.test</a> maybe later</p>',
  })
})

test.each([
  ['our post answers nothing', microblog(), null],
  ['our post answers no usable address', microblog(), 'nonsense'],
  ['it answers another page', microblog({ to: 'https://first.example/2026/other' }), FIRST],
  ['it is for somebody else', microblog({ at: 'https://bob.example/' }), FIRST],
])('nothing when %s: the page is an answer to something else', (_n, page, answers) => {
  expect(readResponse(page, PAGE, POST, answers)).toBeNull()
})

test('a page that answers nothing, or only itself, and shows the post beside its entry still mentions it', () => {
  const mention = { kind: 'mention', authorName: 'jane.example', authorUrl: '', content: '' }
  expect(readResponse(microblog({ to: PAGE }), PAGE, POST, FIRST)).toMatchObject(mention)
  expect(read(html(`${LINK}<div class="h-entry"><a class="u-like-of" href="${FIRST}">l</a></div>`))).toMatchObject(mention)
})

test('nothing at all when the page does not link to the post', () => {
  expect(readResponse(microblog({ shown: '' }), PAGE, POST, FIRST)).toBeNull()
})
