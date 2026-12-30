import { test, expect } from 'vitest'
import { readPage, readPageProfile } from '../src/domain/read-page.ts'
import { parseCandidates } from '../src/logical/acquisition.ts'
import { linksIn } from '../src/webmentions/send.ts'

const page = (inner: string) => `<html><body>${inner}</body></html>`
const entry = (text: string) => page(`<div class="h-entry"><a class="u-url" href="/1">x</a><p class="e-content">${text}</p></div>`)
// Two shapes that hold a thread up. Deep nesting takes a fast machine less than half a second,
// hence the short limits.
const nested = page('<div>'.repeat(300_000))
const links = page(Array.from({ length: 60_000 }, (_, i) => `<a rel="me" href="/${i}">x</a>`).join(''))

test('reads an ordinary page', async () => {
  const { hentries } = await readPage(entry('hello'), 'https://a.test/')
  expect(hentries).toMatchObject([{ content: 'hello', url: 'https://a.test/1' }])
})

test.each([['deep nesting', nested], ['many links', links]])('a page that is slow to read is given up, while this process keeps answering: %s', async (_n, html) => {
  let ticks = 0
  const timer = setInterval(() => { ticks++ }, 10)
  const started = performance.now()
  await expect(readPage(html, 'https://a.test/', { limitMs: 100 })).rejects.toThrow('took too long')
  clearInterval(timer)
  expect(performance.now() - started).toBeLessThan(2000)
  expect(ticks).toBeGreaterThan(3) // the event loop was never held
})

test('pages are read one at a time, and a bad one does not stop the next', async () => {
  const bad = readPage(nested, 'https://a.test/', { limitMs: 100 }).catch((e: Error) => e.message)
  const good = readPage(entry('after'), 'https://a.test/')
  expect(await bad).toContain('took too long')
  expect((await good).hentries[0].content).toBe('after')
})

test('a page over 2 MB is refused before any work', async () => {
  const started = performance.now()
  await expect(readPage(page('x'.repeat(2 * 1024 * 1024)), 'https://a.test/')).rejects.toThrow('too large')
  expect(performance.now() - started).toBeLessThan(50)
})

test('a page that is not a feed keeps its old error, and a slow one says why', async () => {
  await expect(parseCandidates(page('<p>nothing here</p>'), 'https://a.test/')).rejects.toThrow('Unrecognized feed format')
  await expect(parseCandidates(page('x'.repeat(2 * 1024 * 1024)), 'https://a.test/')).rejects.toThrow('too large')
})

test('reads a profile in the same way', async () => {
  const { card, relMe } = await readPageProfile(page('<a class="h-card" rel="me" href="/">Jane</a>'), 'https://a.test/')
  expect(card).toMatchObject({ name: 'Jane', links: ['https://a.test/'] })
  expect(relMe).toEqual(['https://a.test/'])
})

test('profiles have the same limits, and wait in the same line as feeds', async () => {
  await expect(readPageProfile(page('x'.repeat(2 * 1024 * 1024)), 'https://a.test/')).rejects.toThrow('too large')
  const done: string[] = []
  const slow = readPageProfile(nested, 'https://a.test/', { limitMs: 100 }).catch((e: Error) => { done.push(e.message) })
  const feed = readPage(entry('after'), 'https://a.test/').then(() => { done.push('feed') })
  await Promise.all([slow, feed])
  expect(done).toEqual(['web page took too long to read', 'feed'])
})

test('a page the parser fails on gives a sentence, not its raw message', async () => {
  await expect(readPageProfile(page('<p class="h-card"><b class="p-constructor">x</b></p>'), 'https://a.test/')).rejects.toThrow(/^That page could not be read$/)
  await expect(readPageProfile(nested, 'https://a.test/', { limitMs: 100 })).rejects.toThrow('took too long')
  expect(await readPage(page('<p class="h-card"><b class="p-constructor">x</b></p>'), 'https://a.test/')).toEqual({ feedUrl: null, feeds: [], hentries: [] })
})

// parse5 before 8.1.1 threw on this (GHSA-wp8c-jm64-5g84). microformats-parser asks for 7:
// without the override in package.json it would bring its own copy.
test('broken characters in a page stop neither parser', async () => {
  const bad = '\uDC00\uDC00'
  const { mf2 } = await import('microformats-parser')
  expect(mf2(`<p class="h-entry">${bad}</p>`, { baseUrl: 'https://a.example/' }).items).toHaveLength(1)
  expect(linksIn(`${bad}<a href="https://a.example/">x</a>`)).toEqual(['https://a.example/'])
})
