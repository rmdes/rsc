import { test, expect, vi } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createLinkChecker } from '../src/domain/verify-links.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'

const T = '2026-12-29T00:00:00.000Z'
const day = (n: number) => new Date(Date.parse(T) + n * 86_400_000).toISOString()
const A = 'https://a.test/me', B = 'https://b.test/', C = 'https://c.test/'
const ANN = 'https://rsc.test/u/ann'
type Answer = PageAnswer | Error

// `pages` answers by address; the html of a page is its rel=me links, one a line.
async function setup({ links = [A], publicUrl = 'https://rsc.test' as string | null, at = T } = {}) {
  const { raw, profiles } = await createSqliteRepository(':memory:')
  for (const id of ['ann', 'bob']) raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES (?, 'local', ?, ?, ?)`).run(id, id, id, T)
  const save = (urls: string[]) => profiles.save('ann', { bio: '', role: '', pronouns: '', place: '', links: urls }, undefined, T)
  save(links)
  const pages = new Map<string, Answer>()
  const clock = { at }
  const fetchPage = vi.fn(async (url: string): Promise<PageAnswer> => {
    const answer = pages.get(url) ?? page(url)
    if (answer instanceof Error) throw answer
    return answer
  })
  const readPageProfile = vi.fn(async (html: string) => ({ card: null, relMe: html.split('\n').filter(Boolean) }))
  const checker = createLinkChecker({ profiles, fetchPage, readPageProfile, publicUrl, now: () => new Date(clock.at) })
  const state = (url = A) => raw.prepare(`SELECT verified_at AS verified, checked_at AS checked FROM profile_links WHERE user_id = 'ann' AND url = ?`).get(url)
  const asked = () => fetchPage.mock.calls.map(([url]) => url)
  const rename = (handle: string) => raw.prepare(`UPDATE users SET handle = ? WHERE id = 'ann'`).run(handle)
  return { raw, profiles, pages, clock, fetchPage, readPageProfile, checker, state, asked, rename, save }
}
const page = (url: string, ...relMe: string[]): PageAnswer => ({ kind: 'page', html: relMe.join('\n'), url })
const VERIFIED = { verified: T, checked: T }
const UNVERIFIED = { verified: null, checked: T }

test.each([ANN, `${ANN}/`, 'https://RSC.test/U/Ann', 'https://rsc.test/u/ANN/'])('a page that links back as %s verifies', async (back) => {
  const s = await setup()
  s.pages.set(A, page(A, 'https://elsewhere.test/', back))
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual(VERIFIED)
  expect(s.readPageProfile).toHaveBeenCalledWith(expect.any(String), A)
})

test.each([
  [[]], [['https://rsc.test/u/bob']], [['https://rsc.test/u/ann2']], [['https://rsc.test/']],
  [['https://other.test/u/ann']], [['https://rsc.test/u/ann?as=bob']], [['https://rsc.test.evil.test/u/ann']],
])('a page that links to %j does not verify, and loses the mark at once', async (relMe) => {
  const s = await setup()
  s.profiles.markVerified('ann', A, day(-1))
  s.pages.set(A, page(A, ...relMe))
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual(UNVERIFIED)
})

test('a page that is gone loses the mark at once', async () => {
  const s = await setup()
  s.profiles.markVerified('ann', A, day(-1))
  s.pages.set(A, { kind: 'gone' })
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual(UNVERIFIED)
})

test.each(['unreachable', 'refused', 'unreadable', 'failing'])('a page that is %s keeps the mark for 30 days', async (how) => {
  const s = await setup()
  s.profiles.markVerified('ann', A, T)
  if (how === 'unreadable') s.readPageProfile.mockRejectedValue(new Error('That page could not be read'))
  else s.pages.set(A, how === 'failing' ? new Error('no') : { kind: how as 'refused', why: 'no' })
  s.clock.at = day(1)
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual({ verified: T, checked: day(1) })
  s.clock.at = day(31)
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual({ verified: null, checked: day(31) })
})

test.each([
  ['http://a.test/me', 'https://a.test/me'], [A, 'https://www.a.test/me'], ['https://www.a.test/me', A],
  [A, `${A}/`], [`${A}/`, A], ['http://a.test/me', 'http://www.a.test/me/'],
])('%s may end on %s', async (url, end) => {
  const s = await setup({ links: [url] })
  s.pages.set(url, page(end, ANN))
  await s.checker.check('ann', [url])
  expect(s.state(url)).toEqual(VERIFIED)
})

test.each(['http://a.test/me', 'https://b.test/me', 'https://x.a.test/me', 'https://a.test/you', 'https://a.test/', `${A}?to=1`, 'https://a.test:8443/me'])(
  'a link that ends on %s is not verified, whatever that page says', async (end) => {
    const s = await setup()
    s.profiles.markVerified('ann', A, day(-1))
    s.pages.set(A, page(end, ANN))
    await s.checker.check('ann', [A])
    expect(s.state()).toEqual(UNVERIFIED)
  })

test.each([[ANN], []])('a handle that changed while the page was read: nothing is written (%s)', async (...relMe) => {
  const s = await setup()
  s.profiles.markVerified('ann', A, day(-1))
  const before = s.state()
  s.readPageProfile.mockImplementation(async () => {
    s.rename('anna')
    return { card: null, relMe }
  })
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual(before)
  expect(s.raw.prepare(`SELECT handle FROM retired_handles`).pluck().all()).toEqual(['ann'])
})

test('a link or an account that went away while the page was read: nothing is written', async () => {
  const s = await setup()
  s.pages.set(A, page(A, ANN))
  s.readPageProfile.mockImplementationOnce(async () => {
    s.save([])
    return { card: null, relMe: [ANN] }
  })
  await s.checker.check('ann', [A])
  expect(s.state()).toBeUndefined()
  expect(s.raw.prepare(`SELECT count(*) FROM retired_handles`).pluck().get()).toBe(0)
  await s.checker.check('nobody', [A])
  expect(s.fetchPage).toHaveBeenCalledTimes(1)
})

test('without a public address nothing is checked', async () => {
  const s = await setup({ publicUrl: null })
  await s.checker.check('ann', [A])
  expect(await s.checker.sweep()).toBe(0)
  expect(s.fetchPage).not.toHaveBeenCalled()
  expect(s.state()).toEqual({ verified: null, checked: null })
})

test('60 checks an hour, saves and sweeps together', async () => {
  const links = Array.from({ length: 61 }, (_, i) => `https://h${i}.test/`)
  const s = await setup({ links })
  await s.checker.check('ann', links.slice(0, 31))
  expect(await s.checker.sweep()).toBe(29)
  await s.checker.check('ann', links)
  expect(s.asked()).toEqual(links.slice(0, 60))
  expect(s.state(links[60])).toEqual({ verified: null, checked: null })
})

test('the sweep takes the longest unchecked first and skips links checked within 7 days', async () => {
  const D = 'https://d.test/'
  const s = await setup({ links: [A, B, C, D] })
  s.profiles.markVerified('ann', A, day(-8))
  s.profiles.markVerified('ann', B, day(-9))
  s.profiles.markVerified('ann', C, day(-6))
  expect(await s.checker.sweep()).toBe(3)
  expect(s.asked()).toEqual([D, B, A])
  expect(await s.checker.sweep()).toBe(0)
})

test('one link that throws does not stop the others, nor the next call', async () => {
  const s = await setup({ links: [A, B, C] })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.pages.set(A, new Error('fetch'))
  for (const url of [B, C]) s.pages.set(url, page(url, ANN))
  vi.spyOn(s.profiles, 'markVerified').mockImplementationOnce(() => { throw new Error('database is locked') })
  await s.checker.check('ann', [A, B, C])
  expect([s.state(A), s.state(B), s.state(C)]).toEqual([UNVERIFIED, { verified: null, checked: null }, VERIFIED])
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
  await s.checker.check('ann', [B])
  expect(s.state(B)).toEqual(VERIFIED)
})

test('one link at a time, also across calls', async () => {
  const s = await setup({ links: [A, B, C] })
  let open = 0, most = 0
  s.fetchPage.mockImplementation(async (url) => {
    most = Math.max(most, ++open)
    await new Promise((r) => setTimeout(r, 2))
    open--
    return page(url)
  })
  await Promise.all([s.checker.check('ann', [A, B]), s.checker.check('ann', [C]), s.checker.sweep()])
  expect(most).toBe(1)
})
