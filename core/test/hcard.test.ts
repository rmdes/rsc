import { test, expect } from 'vitest'
import { readProfile, samePage } from '../src/domain/hcard.ts'

const PAGE = 'https://jane.example/'
const read = (inner: string, page = PAGE) => readProfile(`<html><body>${inner}</body></html>`, page)
const card = (inner: string) => read(`<div class="h-card">${inner}</div>`).card

const PRIVATE = `
  <a class="u-email" href="mailto:jane@mail.example">jane@mail.example</a>
  <span class="p-tel">+32 400 11 22 33</span>
  <time class="dt-bday" datetime="1980-02-03">3 February</time>
  <a class="u-key" href="/jane-key.asc">KEYTEXT</a>
  <data class="p-geo h-geo"><span class="p-latitude">50.123</span> <span class="p-longitude">4.321</span></data>`
const ADDRESS = `<p class="p-adr h-adr"><span class="p-street-address">12 Hidden Street</span>
  <span class="p-postal-code">9999</span> <span class="p-locality">Springfield</span>, <span class="p-country-name">Belgium</span></p>`

test('reads every field of a full card, and none of the private ones', () => {
  const profile = read(`<div class="h-card">
    <img class="u-photo" src="/jane.jpg" alt="Jane at sea">
    <a class="p-name u-url u-uid" href="/">Jane   Doe</a> <span class="p-pronouns">(she/her)</span>
    <span class="p-job-title">Baker</span> <p class="p-note">Bread and\n boats.</p>
    ${ADDRESS}${PRIVATE}
    <a class="u-url" href="https://code.example/jane">code</a></div>
    <a rel="me" href="https://social.example/@jane">social</a>`)
  expect(profile).toEqual({
    relMe: ['https://social.example/@jane'],
    card: {
      name: 'Jane Doe', photo: 'https://jane.example/jane.jpg', bio: 'Bread and boats.', role: 'Baker', pronouns: 'she/her',
      place: 'Springfield, Belgium', links: [PAGE, 'https://code.example/jane', 'https://social.example/@jane'],
    },
  })
  expect(JSON.stringify(profile)).not.toMatch(/Hidden|9999|1980|February|32 400|mail\.example|key|KEYTEXT|50\.1|4\.3/)
})

test('a photo without alt, a role, one pronoun and a place on the card itself', () => {
  expect(card(`<b class="p-name">Jane</b><img class="u-photo" src="/j.png"><i class="p-role">Editor</i>
    <i class="p-pronoun">they</i><i class="p-locality">Springfield</i>`))
    .toMatchObject({ photo: 'https://jane.example/j.png', role: 'Editor', pronouns: 'they', place: 'Springfield' })
})

test('a place marked as a whole address is not taken', () => {
  expect(card(`<b class="p-name">Jane</b><p class="p-locality h-adr"><i class="p-street-address">12 Hidden Street</i> Springfield</p>`)?.place).toBeNull()
})

test.each([
  ['the values as shown', 'Jane <span class="u-email">jane@x.example</span> <time class="dt-bday">1980-02-03</time>'],
  ['an email link', 'Jane <a class="u-email" href="mailto:jane@x.example">jane@x.example</a>'],
  ['a birthday written out', 'Jane <time class="dt-bday" datetime="1980-02-03">3 February 1980</time>'],
  ['a phone number spelled another way', 'Jane <a class="u-tel" href="tel:+32400112233">0400 11 22 33</a>'],
  ['a position', 'Jane <a class="u-geo" href="geo:50.1,4.3">50.1, 4.3</a>'],
  ['an address', 'Jane <span class="dt-adr">Hidden Street</span>'],
])('a name made of the whole card is dropped when it holds private details: %s', (_n, inner) => {
  const c = card(inner)
  expect(c).not.toBeNull()
  expect(c?.name).toBeNull()
})

test('a name beside private details is kept', () => {
  expect(card(`<b class="p-name">Jane</b>${PRIVATE}`)?.name).toBe('Jane')
  expect(card('Jane <a class="u-url" href="/">home</a>')?.name).toBe('Jane home')
})

const two = (jane: string, other = 'href="https://bob.example/"') =>
  `<div class="h-card"><a class="p-name u-url" ${other}>Bob</a></div><div class="h-card"><a class="p-name u-url ${jane}">Jane</a></div>`
test.each([
  ['by uid', two('u-uid" href="/', 'href="/"'), 'Jane'],
  ['by rel=me', two('" rel="me" href="https://social.example/@jane'), 'Jane'],
  ['by the only url that is the page', two('" href="/'), 'Jane'],
])('of two cards, finds the owner %s', (_n, html, name) => {
  expect(read(html).card?.name).toBe(name)
})

test('two cards and no hint: no card', () => {
  expect(read(two('" href="https://jane.other.example/')).card).toBeNull()
})

test('finds a card inside an entry', () => {
  expect(read('<article class="h-entry"><p class="e-content">Hi</p><a class="p-author h-card" href="/">Jane</a></article>').card?.name).toBe('Jane')
})

test('a page with rel=me links only', () => {
  expect(read('<a rel="me" href="https://social.example/@jane">s</a>')).toEqual({ card: null, relMe: ['https://social.example/@jane'] })
})

test('only web addresses come out', () => {
  const bad = ['mailto:jane@x.example', 'tel:123', 'javascript:alert(1)', 'https://u:p@x.example/', `https://x.example/${'a'.repeat(2048)}`]
  const { card: c, relMe } = read(`<div class="h-card"><b class="p-name">Jane</b><img class="u-photo" src="javascript:alert(1)">
    ${bad.map((u) => `<a class="u-url" rel="me" href="${u}">x</a>`).join('')}</div>`)
  expect(relMe).toEqual([])
  expect(c).toMatchObject({ photo: null, links: [PAGE] })
  for (const u of bad) expect(card(`<b class="p-name">Jane</b><img class="u-photo" src="${u}">`)?.photo).toBeNull()
})

test('one page under several spellings is one link, the page itself first', () => {
  const { card: c } = read(`<div class="h-card"><b class="p-name">Jane</b>
    ${['https://code.example/jane', 'http://code.example/jane', 'https://www.code.example/jane/', 'http://www.jane.example'].map((u) => `<a class="u-url" href="${u}">x</a>`).join('')}</div>`)
  expect(c?.links).toEqual([PAGE, 'https://code.example/jane'])
})

test('samePage', () => {
  expect(samePage('http://www.a.example/x/', 'https://a.example/x')).toBe(true)
  expect(samePage('https://a.example/x?p=1', 'https://a.example/x')).toBe(false)
  expect(samePage('https://a.example/x', 'https://a.example/y')).toBe(false)
  expect(samePage('nothing', 'nothing')).toBe(false)
})

test('samePage takes no longer on a long run of slashes', () => {
  const started = performance.now()
  expect(samePage(`https://a.example/${'/'.repeat(2_000_000)}x`, 'https://a.example/')).toBe(false)
  expect(samePage(`https://a.example/${'/'.repeat(2_000_000)}`, 'https://a.example/')).toBe(true)
  expect(performance.now() - started).toBeLessThan(1000)
})

const JANE = '<a class="h-card" rel="me" href="/jane">Jane</a>'
test.each([
  ['a link', '<a href="//[">x</a>'],
  ['a link with a scheme only', '<a href="http://">x</a><a href="http:">x</a>'],
  ['a link written with entities', '<a href="&#47;/&#91;">x</a>'],
  ['a picture', '<img src="//[">'],
  ['an object', '<object data="//["></object>'],
  ['a rel=me link', '<a rel="me" href="//[">x</a>'],
  ['a video still', '<div class="h-entry"><video class="u-video" poster="//["></video></div>'],
  ['an address given as text', '<div class="h-entry"><span class="u-url">//[</span><data class="u-uid" value="http:"></data></div>'],
  ['a base', '<base href="//[">'],
])('an unusable address in %s does not cost the rest of the page', (_n, broken) => {
  expect(read(broken + JANE)).toMatchObject({ card: { name: 'Jane', links: [PAGE, 'https://jane.example/jane'] }, relMe: ['https://jane.example/jane'] })
})

test('an unusable address in the card itself is left out', () => {
  expect(card('<b class="p-name">Jane</b><img class="u-photo" src="//["><a class="u-url" href="//[">x</a>')).toMatchObject({ name: 'Jane', photo: null, links: [PAGE] })
})

test('a relative base counts from the page', () => {
  expect(read('<base href="/blog/"><a rel="me" href="me">x</a>').relMe).toEqual(['https://jane.example/blog/me'])
})

test('the usual URL is back afterwards, also when the parser fails', () => {
  const before = globalThis.URL
  read(JANE)
  expect(() => read('<a rel="constructor" href="/x">x</a>')).toThrow()
  expect(globalThis.URL).toBe(before)
})

test('an empty page', () => {
  expect(readProfile('', PAGE)).toEqual({ card: null, relMe: [] })
})
