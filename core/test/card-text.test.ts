import { test, expect } from 'vitest'
import { cardText, cut, nameCard } from '@rsc/render/src/card-text.ts'

const base = { title: null as string | null, author: 'Ann', html: '<p>Hello <b>there</b></p>', enclosures: [], siteName: 'RSC' }

test('cut ends at a word, drops trailing punctuation, counts characters not code units', () => {
  expect(cut('short', 70)).toBe('short')
  expect(cut('one two, three', 10)).toBe('one two…')
  expect(cut('a'.repeat(100), 10)).toBe('a'.repeat(9) + '…')
  expect(cut('🎉'.repeat(5), 5)).toBe('🎉'.repeat(5))
})

test('a titled post leads with its title and names the author in the description', () => {
  expect(cardText({ ...base, title: 'My day' })).toEqual({
    headline: 'My day', ogTitle: 'My day', description: 'Ann: Hello there', body: 'My day', photo: null, drawable: true,
  })
})

test('an untitled post leads with its first words and is titled by its author', () => {
  const t = cardText({ ...base, html: `<p>${'word '.repeat(100)}</p>` })
  expect(t.ogTitle).toBe('Ann')
  expect([...t.headline].length).toBeLessThanOrEqual(70)
  expect([...t.description].length).toBeLessThanOrEqual(200)
  expect([...t.body].length).toBeLessThanOrEqual(300)
  expect(t.headline.endsWith('…')).toBe(true)
})

test('a post with nothing to read says who posted it', () => {
  expect(cardText({ ...base, html: '' })).toMatchObject({ headline: 'Post by Ann', description: 'Post by Ann', body: 'Post by Ann' })
  expect(cardText({ ...base, title: 'T', html: '' }).description).toBe('By Ann')
})

test('escaped markup stays text', () => {
  expect(cardText({ ...base, html: '<p>&lt;script&gt; &amp; co</p>' }).body).toBe('<script> & co')
})

test('the photo is the first https image attachment, else the first https <img>', () => {
  const html = '<img src="http://x.test/a.jpg" /><img src="https://x.test/b.jpg?a=1&amp;b=2" loading="lazy" />'
  expect(cardText({ ...base, html }).photo).toBe('https://x.test/b.jpg?a=1&b=2')
  const enclosures = [{ url: 'https://x.test/s.mp3', mimeType: 'audio/mpeg' }, { url: 'https://x.test/p', mimeType: 'image/png' }]
  expect(cardText({ ...base, html, enclosures }).photo).toBe('https://x.test/p')
  expect(cardText({ ...base, enclosures: [{ url: 'https://x.test/p.WEBP?x', mimeType: null }] }).photo).toBe('https://x.test/p.WEBP?x')
})

test('only Latin letters, digits, punctuation and emoji are drawable, in every string on the card', () => {
  expect(cardText({ ...base, html: '<p>Žluťoučký — « déjà » 🎉 100 €</p>' }).drawable).toBe(true)
  expect(cardText({ ...base, html: '<p>静かな復活</p>' }).drawable).toBe(false)
  expect(cardText({ ...base, author: 'Анна' }).drawable).toBe(false)
  expect(cardText({ ...base, siteName: 'サイト' }).drawable).toBe(false)
})

test('a name card checks both of its lines', () => {
  expect(nameCard({ name: 'Ann Lee', line: '@ann', siteName: 'RSC' })).toEqual({ body: 'Ann Lee', drawable: true })
  expect(nameCard({ name: '山田', line: '@y', siteName: 'RSC' }).drawable).toBe(false)
})

test('a very long author name is cut wherever it is used', () => {
  const author = 'Ann '.repeat(250)
  for (const title of [null, 'T']) {
    for (const html of ['', '<p>hi</p>']) {
      const t = cardText({ ...base, author, title, html })
      expect([...t.ogTitle].length).toBeLessThanOrEqual(200)
      expect([...t.description].length).toBeLessThanOrEqual(200)
    }
  }
})

test('the photo url is unescaped, &amp; last', () => {
  const html = '<img src="https://x.test/a.jpg?q=&lt;&gt;&quot;&amp;lt;" />'
  expect(cardText({ ...base, html }).photo).toBe('https://x.test/a.jpg?q=<>"&lt;')
})

test('cut keeps a last word that ends exactly at the limit', () => {
  expect(cut('ab cd efg hij', 10)).toBe('ab cd efg…')
})

test('cut never ends on a joiner or variation selector', () => {
  expect(cut('👨‍👩‍👧 x', 3)).toBe('👨…')
  expect(cut('a❤️ x', 4)).toBe('a\u2764…')
  expect(cut('ab❤️cd', 4)).toBe('ab❤…')
})

test('fancy letters and CJK punctuation are not drawable', () => {
  expect(cardText({ ...base, html: '<p>𝓗𝓮𝓵𝓵𝓸</p>' }).drawable).toBe(false)
  expect(cardText({ ...base, author: '「Ann」' }).drawable).toBe(false)
  expect(nameCard({ name: 'Ann。', line: '@ann', siteName: 'RSC' }).drawable).toBe(false)
  expect(cardText({ ...base, author: 'Ann！' }).drawable).toBe(false)
})

test('an SVG is never the photo; the next usable picture is', () => {
  const png = { url: 'https://x.test/p.png', mimeType: null }
  for (const svg of [{ url: 'https://x.test/a', mimeType: 'image/svg+xml' }, { url: 'https://x.test/a.svg?v=1', mimeType: null }, { url: 'https://x.test/a.SVG', mimeType: 'image/png' }]) {
    expect(cardText({ ...base, enclosures: [svg, png] }).photo).toBe(png.url)
    expect(cardText({ ...base, enclosures: [svg] }).photo).toBeNull()
  }
  const html = '<img src="https://x.test/badge.svg" loading="lazy" /><img src="https://x.test/b.jpg" loading="lazy" />'
  expect(cardText({ ...base, html }).photo).toBe('https://x.test/b.jpg')
})
