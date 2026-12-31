import { expect, test } from 'vitest'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { copyText, firstLink, markdownOf } from '../src/networks/text.ts'

const RSC = 'https://rsc.test/post/0123456789abcdef'
const SHORT = 'rsc.test/post/01234567…'
const html = (markdown: string) => renderPostHtml({ content: markdown, source: 'local' })
const options = (over = {}) => ({ url: RSC, limit: 500, linkBack: false, answers: null, ...over })
const mastodon = (markdown: string, over = {}) => copyText(html(markdown), 'mastodon', options(over)).text
const bluesky = (markdown: string, over = {}) => copyText(html(markdown), 'bluesky', options({ limit: 300, ...over }))
const graphemes = (s: string) => [...new Intl.Segmenter().segment(s)].length
const bytes = (s: string) => Buffer.byteLength(s)
// What a facet covers, read as Bluesky does.
const at = (text: string, f: { byteStart: number; byteEnd: number }) => Buffer.from(text).subarray(f.byteStart, f.byteEnd).toString()
const linked = (c: ReturnType<typeof copyText>) => c.links.map((l) => [at(c.text, l), l.uri])
const tagged = (c: ReturnType<typeof copyText>) => c.tags.map((t) => [at(c.text, t), t.tag])
// As Mastodon counts it, for texts without names of other servers.
const mastodonLength = (s: string) => graphemes(s.replace(/https?:\/\/\S+/g, 'x'.repeat(23)))

test.each([
  ['paragraphs and headings', '# Title\n\nSome **bold** and *slanted*\ntext.\n\nMore.', 'Title\n\nSome bold and slanted\ntext.\n\nMore.'],
  ['a list', 'Buy:\n\n- milk\n- **red** tea\n\nBye.', 'Buy:\n\n- milk\n- red tea\n\nBye.'],
  ['a list in a list', '- one\n  1. two\n  2. three\n- four', '- one\n- two\n- three\n- four'],
  ['a list with paragraphs', '- one\n\n  more\n\n- two', '- one\n\nmore\n\n- two'],
  ['a code block', 'Look:\n\n```js\nif (a) {\n\n  b("x")\n}\n```\n\nEnd', 'Look:\n\nif (a) {\n\n  b("x")\n}\n\nEnd'],
  ['a quote', '> said\n\nI', 'said\n\nI'],
  ['a table', '|a|b|\n|-|-|\n|1|2|', 'a b\n1 2'],
  ['characters HTML escapes', 'a < b & `c > d`', 'a < b & c > d'],
  ['a picture', 'Look ![a cat](https://rsc.test/cat.jpg) there\n\n![](https://rsc.test/b.jpg)', 'Look there'],
  ['nothing', '', ''],
])('plain text of %s', (_n, markdown, text) => {
  expect(mastodon(markdown)).toBe(text)
  expect(bluesky(markdown).text).toBe(text)
})

test('an empty list item gives no line, and none to what follows', () => {
  expect(copyText('<ul><li></li></ul><p>a</p>', 'mastodon', options()).text).toBe('a')
})

test('Bluesky: links stand on their words, counted in bytes', () => {
  const c = bluesky('é ☕ 👨‍👩‍👧‍👦 مرحبا [el **café** ☕](https://a.test/x?a=1&b=2#part) then https://b.test/é, www.c.test')
  expect(linked(c)).toEqual([
    ['el café ☕', 'https://a.test/x?a=1&b=2#part'],
    ['https://b.test/é', 'https://b.test/%C3%A9'],
    ['www.c.test', 'http://www.c.test/'],
  ])
  expect(c.links[0].byteStart).toBe(bytes('é ☕ 👨‍👩‍👧‍👦 مرحبا '))
})

test('Bluesky: links without words or without a web address have no facet', () => {
  expect(bluesky('[](https://a.test) [![x](https://a.test/x.png)](https://a.test/y) me@mail.test [here](/post/1)')).toEqual({ text: 'me@mail.test here', links: [], tags: [] })
})

test('Bluesky: a picture in a link is left out, its words are linked', () => {
  const c = bluesky('Look: [![x](https://a.test/x.png) a cat](https://a.test/y)')
  expect(c.text).toBe('Look: a cat')
  expect(linked(c)).toEqual([['a cat', 'https://a.test/y']])
})

test('Bluesky: hashtags', () => {
  const c = bluesky('é #café (#مرحبا), #a_1 #2026 a#b `#code` [#words](https://a.test) https://a.test/#x #end.')
  expect(tagged(c)).toEqual([['#café', 'café'], ['#مرحبا', 'مرحبا'], ['#a_1', 'a_1'], ['#end', 'end']])
  expect(copyText(html('#tag'), 'mastodon', options())).toEqual({ text: '#tag', links: [], tags: [] })
})

test('Bluesky: the name of a member is a link, other names are text', () => {
  const c = bluesky('Hi [@paul](https://rsc.test/u/paul) and @mia')
  expect(c.text).toBe('Hi @paul and @mia')
  expect(linked(c)).toEqual([['@paul', 'https://rsc.test/u/paul']])
})

test('Bluesky: the link back is short and leads to the post', () => {
  const c = bluesky('Café', { linkBack: true })
  expect(c.text).toBe(`Café\n\n${SHORT}`)
  expect(linked(c)).toEqual([[SHORT, RSC]])
  expect(bluesky('a', { linkBack: true, url: 'https://www.rsc.test/' }).text).toBe('a\n\nrsc.test')
})

test('Mastodon: a bare name calls nobody', () => {
  expect(mastodon('Hi [@paul](https://rsc.test/u/paul), (@mia-b) @a.b. **@c**')).toBe('Hi @\u2060paul, (@\u2060mia-b) @\u2060a.b. @\u2060c')
})

test('Mastodon: other @ signs stay as typed', () => {
  const text = '@mia@social.test me@mail.test https://m.test/@paul https://m.test/x,@paul a @ b'
  expect(mastodon(text)).toBe(text)
  expect(mastodon('`me@mail.test https://m.test/@paul`')).toBe('me@mail.test https://m.test/@paul')
})

test('Mastodon: a bare name in code calls nobody either', () => {
  expect(mastodon('`@media`\n\n```css\n@media x\n```')).toBe('@\u2060media\n\n@\u2060media x')
  expect(bluesky('`@media`').text).toBe('@media')
})

test('Mastodon: addresses of links behind words stand below, in order, each once, before the link back', () => {
  expect(mastodon('[One](https://a.test/1) and [two](https://b.test/2#x), [one again](https://a.test/1).', { linkBack: true }))
    .toBe(`One and two, one again.\n\nhttps://a.test/1\nhttps://b.test/2#x\n${RSC}`)
})

test('Mastodon: an address to be read in the text is not repeated', () => {
  expect(mastodon('[One](https://a.test/1): https://a.test/1')).toBe('One: https://a.test/1')
  expect(mastodon('<https://a.test/?q=> x')).toBe('https://a.test/?q= x')
})

test('Mastodon: an address typed without https:// gets it, or it would be no link there', () => {
  expect(mastodon('See www.a.test/x.')).toBe('See http://www.a.test/x.')
})

test('Mastodon: a picture that is a link gives its address', () => {
  expect(mastodon('[![x](https://a.test/x.png)](https://a.test/y)')).toBe('https://a.test/y')
})

test('the answered page is the first link, once', () => {
  const answers = 'https://blog.test/2026/a-long-address'
  expect(mastodon('Yes, [this](https://a.test/1) and [that](https://blog.test/2026/a-long-address)', { answers, linkBack: true }))
    .toBe(`${answers}\n\nYes, this and that\n\nhttps://a.test/1\n${RSC}`)
  const c = bluesky('Yes [é](https://a.test/1)', { answers })
  expect(c.text).toBe('blog.test/2026/a-long-a…\n\nYes é')
  expect(linked(c)).toEqual([['blog.test/2026/a-long-a…', answers], ['é', 'https://a.test/1']])
})

test('Mastodon: an address counts 23, whatever its length', () => {
  const long = `https://a.test/${'x'.repeat(600)}`
  const exact = `${'a'.repeat(76)} ${long}` // 76 + 1 + 23
  expect(mastodon(exact, { limit: 100 })).toBe(exact)
  expect(mastodon(`a${exact}`, { limit: 100 })).not.toContain(long)
  // Not the marks after it: those are text.
  expect(mastodon(`${long}${'.'.repeat(80)}`, { limit: 100 })).not.toContain('.'.repeat(80))
  // A short one counts 23 too.
  expect(mastodon(`${'a'.repeat(80)} http://a.test`, { limit: 100 })).not.toContain('a.test')
})

test('Mastodon: of a name with a server only the name counts, an invisible sign counts too', () => {
  const far = `@mia@${'x'.repeat(50)}.test ${'a'.repeat(5)}` // 4 + 1 + 5
  expect(mastodon(far, { limit: 10 })).toBe(far)
  expect(mastodon('@mia aaaaa', { limit: 11 })).toBe('@\u2060mia aaaaa')
  expect(mastodon('@mia aaaaa', { limit: 10 })).not.toContain('aaaaa')
})

test('exactly the limit is not cut, one more is, at a word, with the link back', () => {
  const words = 'word '.repeat(59)
  expect(bluesky(`${words}12345`).text).toBe(`${words}12345`)
  const cut = bluesky(`${words}123456`)
  expect(cut.text).toMatch(/^(word )+word…\n\nrsc\.test\/post\/01234567…$/)
  expect(graphemes(cut.text)).toBeLessThanOrEqual(300)
  expect(graphemes(cut.text)).toBeGreaterThan(294)
  expect(linked(cut)).toEqual([[SHORT, RSC]])

  const long = mastodon('word '.repeat(200))
  expect(long.endsWith(`word…\n\n${RSC}`)).toBe(true)
  expect(mastodonLength(long)).toBeLessThanOrEqual(500)
  expect(mastodonLength(long)).toBeGreaterThan(494)
  expect(mastodonLength(mastodon('word '.repeat(2000), { limit: 5000 }))).toBeGreaterThan(4994)
})

test('marks at the cut go', () => {
  expect(bluesky(`${'a'.repeat(200)}, - ${'b'.repeat(150)}`).text).toBe(`${'a'.repeat(200)}…\n\n${SHORT}`)
})

test('a text without spaces is cut between graphemes', () => {
  const c = bluesky('👨‍👩‍👧‍👦'.repeat(200))
  expect(c.text).toMatch(/^(👨‍👩‍👧‍👦)+…\n\nrsc/u)
  expect(bytes(c.text)).toBeLessThanOrEqual(3000)
  expect(bytes(c.text)).toBeGreaterThan(2970)
  expect(graphemes(bluesky('漢'.repeat(400)).text)).toBe(300)
})

test('Bluesky: never more than 3,000 bytes', () => {
  const c = bluesky('👨‍👩‍👧‍👦 '.repeat(140), { linkBack: true })
  expect(graphemes(c.text)).toBeLessThan(300)
  expect(bytes(c.text)).toBeLessThanOrEqual(3000)
  expect(c.text).toContain('…\n\nrsc')
})

test('a link is kept as a whole or not at all, with its facet and its address', () => {
  const markdown = `${'word '.repeat(50)}[${'some words '.repeat(8)}here](https://a.test/1) #tag`
  const c = bluesky(markdown)
  expect(c.text).not.toContain('some')
  expect(linked(c)).toEqual([[SHORT, RSC]])
  expect(c.tags).toEqual([])
  const m = mastodon(`${'word '.repeat(90)}[${'some words '.repeat(8)}here](https://a.test/1)`)
  expect(m).not.toContain('some')
  expect(m).not.toContain('a.test')
})

test('Mastodon: room is kept for the addresses of the links that stay', () => {
  const m = mastodon(Array.from({ length: 60 }, (_, i) => `[link${i}](https://a.test/${i}) and words`).join(' '))
  const [text, addresses] = m.split('\n\n')
  const names = [...text.matchAll(/link(\d+)/g)].map(([, i]) => `https://a.test/${i}`)
  expect(names.length).toBeGreaterThan(5)
  expect(addresses.split('\n')).toEqual([...names, RSC])
  expect(mastodonLength(m)).toBeLessThanOrEqual(500)
  expect(mastodonLength(m)).toBeGreaterThan(450)
})

test('an address is never cut, and … does not become a part of it', () => {
  const m = mastodon(`${'a'.repeat(60)} https://a.test/1 ${'b'.repeat(100)}`, { limit: 130 })
  expect(m).toBe(`${'a'.repeat(60)} https://a.test/1 …\n\n${RSC}`)
  expect(bluesky(`${'word '.repeat(50)}\`https://a.test/${'x'.repeat(100)}\``).text).not.toContain('https')
})

test('when not even the first link fits, only the link back is left', () => {
  expect(bluesky(`[${'word '.repeat(80)}end](https://a.test)`).text).toBe(SHORT)
})

test('the first link: elsewhere, no member and no file', () => {
  expect(firstLink(html('[@paul](https://rsc.test/u/paul) https://rsc.test/post/2 https://a.test/x.png [this](https://a.test/1) https://b.test'), RSC)).toBe('https://a.test/1')
  expect(firstLink(html('nothing'), RSC)).toBeNull()
})

test('the first link keeps its #', () => {
  expect(firstLink(html('[@paul](https://rsc.test/u/paul) [this](https://a.test/day?a=1&b=2#note) https://a.test/day?a=1&b=2#other'), RSC)).toBe('https://a.test/day?a=1&b=2#note')
})

test.each([
  ['letters', `<p>${'a'.repeat(100_000)}</p>`],
  ['words', `<p>${'word '.repeat(20_000)}</p>`],
  ['links', '<p><a href="https://a.test/1">x</a> </p>'.repeat(5_000)],
  ['different links', Array.from({ length: 5_000 }, (_, i) => `<a href="https://a.test/${i}">x</a> `).join('')],
  ['addresses without https://', '<a href="http://www.a.test">www.a.test</a> '.repeat(5_000)],
  ['one long address', `<p>https://a.test/${'x'.repeat(100_000)}</p>`],
  ['an address with open brackets', `<p>https://a.test/${'('.repeat(100_000)}</p>`],
  ['marks after an address', `<p>https://a.test/${'.'.repeat(100_000)}</p>`],
  ['names', `<p>${'@a-'.repeat(33_000)}</p>`],
  ['names with a server', `<p>${'@a@b '.repeat(20_000)}</p>`],
  ['tags', `<p>${'#1 #a '.repeat(17_000)}</p>`],
  ['line breaks', `<pre><code>a${'\n'.repeat(100_000)}b</code></pre>`],
  ['one grapheme', `<p>a${'\u0301'.repeat(100_000)}</p>`],
  ['deep nesting', `${'<blockquote>'.repeat(20_000)}a`],
])('100,000 characters end fast: %s', (_n, input) => {
  const started = performance.now()
  // A limit nothing reaches, so that all of it is counted.
  copyText(input, 'mastodon', options({ limit: 1_000_000 }))
  copyText(input, 'mastodon', options())
  copyText(input, 'bluesky', options({ limit: 300 }))
  expect(performance.now() - started).toBeLessThan(2_000)
})

test('HTML from an app keeps its bold and italic words', () => {
  const said = (html: string) => markdownOf(html)
  expect(said('<p>This post has <b>bold</b> and <i>italic</i> text.</p>')).toBe('This post has **bold** and *italic* text.')
  expect(said('<p><strong>Both <em>of them</em></strong>, <b> spaces </b>and <b><a href="https://a.example/">a link</a></b></p>')).toBe('**Both *of them***, **spaces** and **[a link](https://a.example/)**')
  // Around whole blocks the signs would stand there as signs.
  expect(said('<b><p>One</p><p>Two</p></b><b></b>')).toBe('One\n\nTwo')
  const start = performance.now()
  said('<b>'.repeat(20_000) + 'x')
  said('<b>x</b>'.repeat(12_000))
  said(`<b>x${' '.repeat(90_000)}y</b>`)
  expect(performance.now() - start).toBeLessThan(3000)
})
