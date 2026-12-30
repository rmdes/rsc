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
    shared: { image: 'https://jane.example/og.jpg', whole: false }, act: null,
    author: { name: 'Jane Doe', url: 'https://jane.example/', photo: 'https://jane.example/me.jpg' }, owner: null,
  })
})

test('a note has no title: its text is the summary, cut at a word', () => {
  const r = readCard(entry(`${JANE}<a class="u-url" href="${PAGE}"></a><p class="e-content p-name">${'word '.repeat(100)}</p>`, og), PAGE)
  expect(r.title).toBeNull()
  expect(r.summary).toMatch(/^word .*word…$/)
  expect([...r.summary!].length).toBeLessThanOrEqual(300)
})

test('tags stand in for what the entry does not say, and for a page without one', () => {
  expect(readCard(entry(`<h1 class="p-name">Mine</h1><a class="u-url" href="${PAGE}"></a>`, og), PAGE)).toMatchObject({ title: 'Mine', summary: 'OG text', picture: 'https://jane.example/og.jpg' })
  expect(readCard(`<head><title>Tab</title>${og}<meta name="author" content="Ann"></head><p>x`, PAGE))
    .toMatchObject({ title: 'OG title', author: { name: 'Ann', url: null, photo: null } })
  expect(readCard('<title> Only  this </title><meta name="description" content="About">', PAGE)).toMatchObject({ title: 'Only this', summary: 'About', author: null, picture: null })
  expect(readCard('<p>nothing', PAGE)).toEqual({ title: null, summary: null, picture: null, shared: null, act: null, author: null, owner: null, oembed: null })
})

const meta = (tags: Record<string, string>) => Object.entries(tags).map(([name, content]) => `<meta property="${name}" content="${content}">`).join('')

test('the shared picture: og:image, over https if the page has it so, else that of twitter', () => {
  const image = (tags: Record<string, string>) => readCard(meta(tags), PAGE).shared?.image
  const twitter = { 'twitter:image': '/t.jpg' }
  expect(image({ ...twitter, 'og:image': '/a.jpg' })).toBe('https://jane.example/a.jpg')
  expect(image({ ...twitter, 'og:image': 'http://jane.example/a.jpg', 'og:image:secure_url': '/s.jpg' })).toBe('https://jane.example/s.jpg')
  expect(image({ ...twitter, 'og:image:url': '/u.jpg' })).toBe('https://jane.example/u.jpg')
  expect(image(twitter)).toBe('https://jane.example/t.jpg')
  expect(image({ 'og:image': 'javascript:alert(1)' })).toBeUndefined()
})

test.each([
  ['1200 × 630', { 'og:image:width': '1200', 'og:image:height': '630', 'twitter:card': 'summary' }, false],
  ['600 × 400', { 'og:image:width': '600', 'og:image:height': '400' }, false],
  ['599 × 400', { 'og:image:width': '599', 'og:image:height': '400' }, true],
  ['400 × 600', { 'og:image:width': '400', 'og:image:height': '600', 'twitter:card': 'summary_large_image' }, true],
  ['no size', {}, false],
  ['no size, a small card for twitter', { 'twitter:card': 'summary' }, true],
  ['no size, a large card for twitter', { 'twitter:card': 'summary_large_image' }, false],
  ['half a size, a small card for twitter', { 'og:image:width': '1200', 'twitter:card': 'summary' }, true],
  ['sizes that are none, a small card for twitter', { 'og:image:width': 'wide', 'og:image:height': '0', 'twitter:card': 'summary' }, true],
])('a shared picture with %s', (_n, tags, whole) => {
  expect(readCard(meta({ 'og:image': '/a.jpg', ...tags }), PAGE).shared).toEqual({ image: 'https://jane.example/a.jpg', whole })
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

test('the owner is the page\'s own h-card, also beside an entry, and nobody else', () => {
  const home = 'https://jane.example/jane'
  const jane = '<div class="h-card"><a class="p-name u-url" href="/jane">Jane Doe</a><img class="u-photo" src="/me.jpg"></div>'
  const bob = '<div class="h-card"><a class="p-name u-url" href="https://bob.example/">Bob</a><img class="u-photo" src="/bob.jpg"></div>'
  const guest = '<article class="h-entry"><h2 class="p-name">By a guest</h2><span class="p-author h-card">Bob</span><div class="e-content">Text</div></article>'
  const owner = { name: 'Jane Doe', url: home, photo: 'https://jane.example/me.jpg' }
  expect(readCard(jane + guest, home)).toMatchObject({ title: 'By a guest', author: { name: 'Bob' }, owner })
  expect(readCard(jane, home)).toMatchObject({ author: owner, owner })
  for (const html of [bob, guest, '<meta name="author" content="Bob">']) expect(readCard(html, home).owner, html).toBeNull()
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
  expect(readCard(entry(`${JANE}<a class="u-url" href="${PAGE}"></a><p class="e-content">Hi</p>`, '<meta property="og:title" content="Jane Doe">'), PAGE)).toMatchObject({ title: null, summary: 'Hi' })
  // … or only the site, which is no title of a note; the home page keeps it
  const site = '<meta property="og:title" content="Jane on the web"><meta property="og:site_name" content="Jane on the web">'
  expect(readCard(entry(`${JANE}<a class="u-url" href="${PAGE}"></a><p class="e-content">Hi</p>`, site), PAGE)).toMatchObject({ title: null, summary: 'Hi' })
  expect(readCard(`<title>Jane on the web</title>${site}<p>Welcome`, 'https://jane.example/').title).toBe('Jane on the web')
  expect(readCard(`<div class="h-feed">${JANE}<article class="h-entry"><h1 class="p-name">X</h1><a class="u-url" href="${PAGE}"></a></article></div>`, PAGE).author?.name).toBe('Jane Doe')
})

test('oEmbed is named only without an entry and an author', () => {
  const link = '<link rel="alternate" type="application/json+oembed" href="https://v.example/oembed?url=x">'
  expect(readCard(`<title>V</title>${link}`, PAGE).oembed).toBe('https://v.example/oembed?url=x')
  expect(readCard(`<title>V</title>${link}<meta name="author" content="Ann">`, PAGE).oembed).toBeNull()
  expect(readCard(entry(`<h1 class="p-name">Mine</h1><a class="u-url" href="${PAGE}"></a>`, link), PAGE).oembed).toBeNull()
  expect(readCard(`<title>V</title>${link.replace('https:', 'javascript:')}`, PAGE).oembed).toBeNull()
})

test('hidden characters go, bad addresses go, and markup is only text', () => {
  const r = readCard(entry(`<h1 class="p-name">a\u202Eb &lt;b&gt;x&lt;/b&gt;</h1><a class="u-url" href="${PAGE}"></a><img class="u-photo" src="javascript:alert(1)">`), PAGE)
  expect(r.title).toBe('ab <b>x</b>')
  expect(r.picture).toBeNull()
})

test('the job runs in the page thread, and a hostile page is given up', async () => {
  expect((await readPageCard('<title>T</title>', PAGE)).title).toBe('T')
  await expect(readPageCard('<div>'.repeat(300_000), PAGE, { limitMs: 300 })).rejects.toThrow()
})

const BOB = '<span class="p-author h-card"><a class="u-url p-name" href="https://bob.example/">Bob Troll</a></span>'
const bob = (url: string) => `<div class="h-card"><a class="u-url p-name" href="${url}">Bob Troll</a></div>`
const comment = (n: number) => `<div class="h-entry">${BOB}<a class="u-url" href="${PAGE}#comment-${n}">#</a><div class="e-content">Buy pills</div></div>`
const oldComment = (n: number) => `<div class="hentry"><span class="author vcard"><a class="url fn" href="https://bob.example/">Bob Troll</a></span><a href="${PAGE}#comment-${n}" rel="bookmark">#</a><div class="entry-content">Buy pills</div></div>`

test.each([
  ['comments addressed by fragment', comment(5) + comment(6)],
  ['old comments with a bookmark by fragment', oldComment(5) + oldComment(6)],
  ['a card at a fragment of the page', bob(`${PAGE}#comment-5`)],
  ['a card with an empty address', bob('')],
  ['a card whose address is only a question mark', bob('?')],
  ['a card with a link without href', '<div class="h-card"><a class="u-url p-name">Bob Troll</a></div>'],
  ['a card with an empty picture as address', '<div class="h-card"><span class="p-name">Bob Troll</span><img class="u-url" src=""></div>'],
  ['an old card with an empty address', '<div class="vcard"><span class="fn">Bob Troll</span><a class="url" href=""></a></div>'],
  ['a linked card with an empty address', '<a class="h-card" href="">Bob Troll</a>'],
  ['a card in a cite', `<div class="h-cite">${bob(PAGE)}<p class="p-content">Buy pills</p></div>`],
  ['a lone comment without address or title', `<div class="h-entry">${BOB}<p class="e-content">Buy pills</p></div>`],
  ['a lone bare entry', '<div class="h-entry">Bob Troll: Buy pills</div>'],
  ['a card with rel=me to its own site', '<a class="h-card" rel="me" href="https://bob.example/">Bob Troll</a>'],
  ['a card with rel=me to a deeper path', '<a class="h-card" rel="me" href="https://jane.example/bob">Bob Troll</a>'],
])('a commenter does not reach the card: %s', (_n, body) => {
  const card = readCard(`<title>Mine</title>${body}`, PAGE)
  expect(card.author).toBeNull()
  expect(JSON.stringify(card)).not.toMatch(/Bob|pills/)
})

test('a card for the whole site, linked with rel=me to the front page, names the author', () => {
  const html = `<title>T</title><article><h1>Post</h1></article><footer><a class="h-card" rel="me" href="https://jane.example/">Jane Doe</a></footer>`
  expect(readCard(html, PAGE).author?.name).toBe('Jane Doe')
})

test.each([
  ['old adr and geo', 'adr', 'geo'],
  ['p-adr and p-geo', 'p-adr', 'p-geo'],
])('where somebody lives is no part of their name: %s', (_n, adr, geo) => {
  const inside = `Jane <span class="${adr}">12 Main Street</span> <span class="${geo}">51.5;4.4</span>`
  const own = readCard(`<title>T</title><a class="h-card" href="${PAGE}">${inside}</a>`, PAGE)
  const by = readCard(entry(`<h1 class="p-name">X</h1><a class="u-url" href="${PAGE}"></a><a class="p-author h-card" href="/">${inside}</a>`), PAGE)
  expect([own.author?.name, by.author?.name]).toEqual(['Jane', 'Jane'])
})

test('an email or a phone number as plain text is no part of a name or a text', () => {
  const inside = 'Jane <span class="u-email">jane@x.test</span> <span class="u-tel">555 0100</span>'
  expect(readCard(`<title>T</title><div class="h-card"><a class="u-url" href="${PAGE}"></a>${inside}</div>`, PAGE).author?.name).toBe('Jane')
  const r = readCard(entry(`<a class="u-url" href="${PAGE}"></a><span class="p-author h-card">${inside}</span><p class="e-content">Hi <span class="u-email">jane@x.test</span></p>`), PAGE)
  expect([r.author?.name, r.summary]).toEqual(['Jane', 'Hi'])
})

test('a wrapper that is only styled as adr or geo keeps its entry', () => {
  expect(readCard(`<div class="geo adr">${entry('<h1 class="p-name">Mine</h1><div class="e-content">Text</div>')}</div>`, PAGE).title).toBe('Mine')
})

test('a heading the text begins with is a title', () => {
  const html = entry(`<a class="u-url" href="${PAGE}"></a><div class="e-content"><h1 class="p-name">Rust</h1> is a language</div>`)
  expect(readCard(html, PAGE)).toMatchObject({ title: 'Rust', summary: null })
})

test.each([
  ['a name cut with an ellipsis', '<p class="p-name">Hello there…</p>', ''],
  ['a name cut with three dots', '<p class="p-name">Hello there...</p>', ''],
  ['og:title that begins the text', '', '<meta property="og:title" content="Hello there…">'],
])('a note: %s', (_n, name, head) => {
  const html = entry(`<a class="u-url" href="${PAGE}"></a>${name}<div class="e-content">Hello there, everybody</div>`, head)
  expect(readCard(html, PAGE)).toMatchObject({ title: null, summary: 'Hello there, everybody' })
})

test('the title of a drawing is not the page\'s', () => {
  expect(readCard('<svg><title>Logo</title></svg><h1>x</h1>', PAGE).title).toBeNull()
})

test.each([
  ['without an address', ''],
  ['addressed by a fragment alone', '<a class="u-url" href="#c5">#</a>'],
])('a lone comment whose text is its name is not the page: %s', (_n, link) => {
  const card = readCard(`<head>${og}</head><div class="h-entry"><a class="p-author h-card" href="https://bob.example/">Bob</a><p class="p-name e-content">Buy pills</p>${link}</div>`, PAGE)
  expect(card).toMatchObject({ title: 'OG title', summary: 'OG text', author: null })
  expect(JSON.stringify(card)).not.toMatch(/Bob|pills/)
})

test('a lone entry without an address counts when its title and text differ', () => {
  expect(readCard(entry('<h1 class="p-name">Mine</h1><div class="e-content">Text</div>', og), PAGE).title).toBe('Mine')
})

test.each([
  '<data class="p-name" value=""></data>',
  '<data class="p-author" value=""></data>',
  '<a class="u-author" href=""></a>',
  '<a class="p-author h-card" href=""></a>',
])('an empty field is not shown: %s', (field) => {
  const card = readCard(entry(`${field}<a class="u-url" href="${PAGE}"></a><div class="e-content">Text</div>`), PAGE)
  expect(card.author).toBeNull()
  expect(card.title).toBeNull()
})

test('an author with an empty address has none', () => {
  const by = '<a class="p-author h-card" href="">Jane</a>'
  expect(readCard(entry(`${by}<a class="u-url" href="${PAGE}"></a>`), PAGE).author).toEqual({ name: 'Jane', url: null, photo: null })
})

test('the card of the front page is not that of a page with a query', () => {
  const card = '<a class="h-card" href="https://jane.example/">Jane Doe</a>'
  expect(readCard(card, 'https://jane.example/?p=5').author).toBeNull()
  expect(readCard(`<a rel="me" href="/">me</a>${card}`, 'https://jane.example/?p=5').author?.name).toBe('Jane Doe')
})

test('the author\'s address is the one that made the card the page\'s', () => {
  const card = '<div class="h-card"><a class="u-url" href="https://else.example/jane">else</a><a class="u-url p-name" href="https://jane.example/">Jane</a></div>'
  expect(readCard(card, 'https://jane.example/').author?.url).toBe('https://jane.example/')
})
