import { test, expect, vi } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createLinkChecker } from '../src/domain/verify-links.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { HandleTakenError } from '../src/domain/types.ts'

// The parser belongs in the page thread: the checker must not load it here.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })

const T = '2026-12-29T00:00:00.000Z'
const day = (n: number) => new Date(Date.parse(T) + n * 86_400_000).toISOString()
const A = 'https://a.test/me', B = 'https://b.test/', C = 'https://c.test/'
const ANN = 'https://rsc.test/u/ann'
type Answer = PageAnswer | Error

// `pages` answers by address; the html of a page is its rel=me links, one a line.
async function setup({ links = [A], publicUrl = 'https://rsc.test' as string | null, at = T } = {}) {
  const { raw, profiles } = await createSqliteRepository(':memory:')
  for (const id of ['ann', 'bob', 'cat', 'dan']) raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES (?, 'local', ?, ?, ?)`).run(id, id, id, T)
  const save = (urls: string[], id = 'ann') => profiles.save(id, { bio: '', role: '', pronouns: '', place: '', links: urls }, undefined, T)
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
  const state = (url = A, id = 'ann') => raw.prepare(`SELECT verified_at AS verified, checked_at AS checked FROM profile_links WHERE user_id = ? AND url = ?`).get(id, url)
  const asked = () => fetchPage.mock.calls.map(([url]) => url)
  const store = createLogicalStore(createDatabaseContext(raw))
  const rename = (handle: string, id = 'ann') => store.updateUserProfile(id, { handle })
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

test.each([[ANN], []])('a handle that changed while the page was read gets no mark (%s)', async (...relMe) => {
  const s = await setup()
  s.pages.set(A, page(A, ...relMe))
  s.readPageProfile.mockImplementationOnce(async () => {
    s.rename('anna')
    return { card: null, relMe }
  })
  await s.checker.check('ann', [A])
  expect(s.state()).toEqual({ verified: null, checked: null })
  // The website links to /u/ann: only its former owner may have that again.
  if (relMe.length) expect(() => s.rename('ann', 'bob')).toThrow(HandleTakenError)
  expect(s.rename('ann').handle).toBe('ann')
})

test('an account deleted while its page was read leaves its handle retired', async () => {
  const s = await setup()
  s.readPageProfile.mockImplementationOnce(async () => {
    s.raw.prepare(`DELETE FROM users WHERE id = 'ann'`).run()
    return { card: null, relMe: [ANN] }
  })
  await s.checker.check('ann', [A])
  expect(() => s.rename('ann', 'bob')).toThrow(HandleTakenError)
})

test('someone who took the old handle before that check ended does not inherit the mark', async () => {
  const s = await setup()
  s.save([A], 'bob')
  s.pages.set(A, page(A, ANN))
  s.readPageProfile.mockImplementationOnce(async () => {
    s.rename('anna')
    s.rename('ann', 'bob')
    return { card: null, relMe: [ANN] }
  })
  await s.checker.check('ann', [A])
  await s.checker.check('bob', [A])
  expect(s.state(A, 'bob')).toEqual(UNVERIFIED)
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

const many = (name: string, length: number) => Array.from({ length }, (_, i) => `https://${name}${i}.test/`)

test('60 checks an hour, saves and sweeps together', async () => {
  const s = await setup({ links: many('a', 16) })
  for (const id of ['bob', 'cat', 'dan']) s.save(many(id, 16), id)
  await s.checker.check('ann', many('a', 16))
  await s.checker.check('bob', many('bob', 15))
  expect(await s.checker.sweep()).toBe(29)
  await s.checker.check('dan', many('dan', 16))
  expect(s.asked()).toEqual([...many('a', 16), ...many('bob', 16), ...many('cat', 16), ...many('dan', 12)])
  expect(s.state('https://dan12.test/', 'dan')).toEqual({ verified: null, checked: null })
})

test('20 checks an hour for one member: other people keep theirs', async () => {
  const s = await setup({ links: [] })
  s.save([B], 'bob')
  s.save([C], 'cat')
  s.profiles.markVerified('cat', C, day(-8))
  for (let i = 0; i < 7; i++) {
    const links = many(`n${i}x`, 10)
    s.save(links)
    await s.checker.check('ann', links)
  }
  expect(s.fetchPage).toHaveBeenCalledTimes(20)
  await s.checker.check('bob', [B])
  expect(await s.checker.sweep()).toBe(1)
  expect(s.asked().slice(20)).toEqual([B, C])
})

test('the mark of a site that is down ends at 30 days, not at the next weekly check', async () => {
  const s = await setup()
  s.profiles.markVerified('ann', A, T)
  s.pages.set(A, { kind: 'unreachable', why: 'no' })
  let hours = 0
  for (; hours < 40 * 24 && s.profiles.get('ann').links[0].verified; hours++) {
    s.clock.at = day(hours / 24)
    await s.checker.sweep()
  }
  expect(hours - 1).toBe(30 * 24 + 1)
})

test('marks end at 30 days also when the hour is used up', async () => {
  const s = await setup({ links: many('a', 20) })
  for (const id of ['bob', 'cat']) s.save(many(id, 20), id)
  s.save([A], 'dan')
  s.profiles.markVerified('dan', A, day(-31))
  for (const id of ['a', 'bob', 'cat']) await s.checker.check(id === 'a' ? 'ann' : id, many(id, 20))
  expect(await s.checker.sweep()).toBe(0)
  expect(s.state(A, 'dan')).toEqual({ verified: null, checked: day(-31) })
})

test('someone waiting for approval is not checked; after approval the next sweep takes them', async () => {
  const s = await setup()
  s.raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES ('auth-ann', 'ann', 'ann@x.test', 1, ?, ?, 0)`).run(T, T)
  s.raw.prepare(`UPDATE users SET auth_user_id = 'auth-ann', approved_at = NULL WHERE id = 'ann'`).run()
  await s.checker.check('ann', [A])
  expect(await s.checker.sweep()).toBe(0)
  expect(s.fetchPage).not.toHaveBeenCalled()
  s.raw.prepare(`UPDATE users SET approved_at = ? WHERE id = 'ann'`).run(T)
  expect(await s.checker.sweep()).toBe(1)
})

test('a link removed or checked while it waited is neither fetched nor counted', async () => {
  const s = await setup({ links: [A, B, C] })
  s.fetchPage.mockImplementationOnce(async (url) => {
    s.save([A, C])
    s.profiles.markFailed('ann', C, T, true)
    return page(url)
  })
  expect(await s.checker.sweep()).toBe(1)
  expect(s.asked()).toEqual([A])
  await s.checker.check('ann', [B])
  expect(s.fetchPage).toHaveBeenCalledTimes(1)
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
