import { test, expect } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { HandleTakenError } from '../src/domain/types.ts'
import { validateProfile, type ProfileFields } from '../src/domain/profile.ts'

const T = '2026-12-29T00:00:00.000Z'
const day = (n: number) => new Date(Date.parse(T) + n * 86_400_000).toISOString()
type Raw = InstanceType<typeof Database>

function person(raw: Raw, id: string, verified = 1) {
  raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, ?, ?, ?, 0)`).run(`auth-${id}`, id, `${id}@x.test`, verified, '2020-01-01T00:00:00.000Z', T)
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id) VALUES (?, 'local', ?, ?, ?, ?)`).run(id, id, id, T, `auth-${id}`)
}
async function setup(...ids: string[]) {
  const repo = await createSqliteRepository(':memory:')
  const store = createLogicalStore(createDatabaseContext(repo.raw))
  for (const id of ids) person(repo.raw, id)
  return { repo, raw: repo.raw as Raw, p: repo.profiles, store, service: createService(repo, createEventBus(), null, store) }
}
const fields = (over: Partial<ProfileFields> = {}): ProfileFields => ({ bio: '', role: '', pronouns: '', place: '', links: [], ...over })
const A = 'https://a.test/', B = 'https://b.test/'
const EMPTY = { bio: '', role: '', pronouns: '', place: '', links: [], avatar: null, updatedAt: null }
const link = (raw: Raw, url: string) => raw.prepare(`SELECT verified_at AS verified, checked_at AS checked FROM profile_links WHERE url = ?`).get(url)
const rows = (raw: Raw) => raw.prepare(`SELECT (SELECT count(*) FROM profiles) + (SELECT count(*) FROM profile_links)`).pluck().get()

test('an account without a profile reads as empty; a saved one reads back, links in order', async () => {
  const { p, service } = await setup('ann')
  expect(service.profiles).toBe(p)
  expect(p.get('ann')).toEqual(EMPTY)
  expect(p.picture('ann')).toBeUndefined()
  expect([p.handleOf('ann'), p.handleOf('nobody')]).toEqual(['ann', undefined])
  const f = { bio: 'one\ntwo', role: 'Baker', pronouns: 'she/her', place: 'Ghent' }
  expect(p.save('ann', { ...f, links: [B, A] }, undefined, T)).toEqual({ check: [B, A] })
  expect(p.get('ann')).toEqual({ ...f, links: [{ url: B, verified: false }, { url: A, verified: false }], avatar: null, updatedAt: T })
  p.save('ann', { ...f, links: [A, B] }, undefined, day(1))
  expect(p.get('ann')).toMatchObject({ links: [{ url: A }, { url: B }], updatedAt: day(1) })
})

test('the picture is kept, replaced or removed, and its version follows the bytes', async () => {
  const { p } = await setup('ann')
  p.save('ann', fields(), Buffer.from('one'), T)
  const v = p.get('ann').avatar
  expect(v).toMatch(/^[0-9a-f]{16}$/)
  p.save('ann', fields({ bio: 'x' }), undefined, day(1))
  expect(p.picture('ann')).toEqual({ jpeg: Buffer.from('one'), version: v })
  expect(p.get('ann').avatar).toBe(v)
  p.save('ann', fields(), Buffer.from('one'), day(2))
  expect(p.get('ann').avatar).toBe(v)
  p.save('ann', fields(), Buffer.from('two'), day(3))
  expect(p.get('ann').avatar).not.toBe(v)
  p.save('ann', fields(), null, day(4))
  expect([p.picture('ann'), p.get('ann').avatar]).toEqual([undefined, null])
})

test('clear empties the profile and leaves the account and other people alone', async () => {
  const { p } = await setup('ann', 'bob')
  for (const id of ['ann', 'bob']) p.save(id, fields({ bio: 'x', links: [A] }), Buffer.from('one'), T)
  p.clear('ann', day(1))
  expect(p.get('ann')).toEqual({ ...EMPTY, updatedAt: day(1) })
  expect(p.handleOf('ann')).toBe('ann')
  expect(p.get('bob')).toMatchObject({ bio: 'x', links: [{ url: A }], updatedAt: T })
})

test('a kept link keeps its mark; only new links are to be checked; checks leave updated_at alone', async () => {
  const { p, raw } = await setup('ann')
  p.save('ann', fields({ links: [A] }), undefined, T)
  p.markVerified('ann', A, day(1))
  expect(p.get('ann')).toMatchObject({ links: [{ url: A, verified: true }], updatedAt: T })
  expect(p.save('ann', fields({ links: [A] }), undefined, day(2))).toEqual({ check: [] })
  expect(p.save('ann', fields({ links: [B, A] }), undefined, day(2))).toEqual({ check: [B] })
  expect(link(raw, A)).toEqual({ verified: day(1), checked: day(1) })
  // taken off and put back: it starts again
  p.save('ann', fields({ links: [B] }), undefined, day(3))
  expect(p.save('ann', fields({ links: [A] }), undefined, day(3))).toEqual({ check: [A] })
  expect(p.get('ann').links).toEqual([{ url: A, verified: false }])
})

test('a definite failure takes the mark at once, any other after 30 days without success', async () => {
  const { p, raw } = await setup('ann')
  p.save('ann', fields({ links: [A] }), undefined, T)
  p.markVerified('ann', A, T)
  p.markFailed('ann', A, day(30), false)
  expect(link(raw, A)).toEqual({ verified: T, checked: day(30) })
  p.markFailed('ann', A, day(31), false)
  expect(link(raw, A)).toEqual({ verified: null, checked: day(31) })
  p.markVerified('ann', A, day(32))
  p.markVerified('ann', A, day(60)) // counts from the last success
  p.markFailed('ann', A, day(63), false)
  expect(p.get('ann').links[0].verified).toBe(true)
  p.markFailed('ann', A, day(64), true)
  expect(link(raw, A)).toEqual({ verified: null, checked: day(64) })
})

test('due links: never checked first, then the longest unchecked', async () => {
  const { p, raw } = await setup('ann', 'bob')
  p.save('ann', fields({ links: [A, B] }), undefined, T)
  p.save('bob', fields({ links: [A, B] }), undefined, T)
  p.markFailed('ann', A, day(2), true)
  p.markVerified('ann', B, day(1))
  p.markVerified('bob', A, day(9))
  raw.prepare(`UPDATE users SET approved_at = ?`).run(T)
  const due = [{ userId: 'bob', url: B }, { userId: 'ann', url: B }, { userId: 'ann', url: A }]
  expect(p.dueLinks(day(5), 10)).toEqual(due)
  expect(p.dueLinks(day(5), 2)).toEqual(due.slice(0, 2))
  raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = 'bob'`).run() // waits for approval
  expect(p.dueLinks(day(5), 10)).toEqual(due.slice(1))
})

test('deleting the account by any path leaves no profile rows', async () => {
  const { p, raw, repo, service, store } = await setup('ann', 'bob')
  person(raw, 'cat', 0)
  person(raw, 'dan', 0)
  const fill = (id: string) => p.save(id, fields({ bio: 'x', links: [A] }), Buffer.from('one'), T)
  fill('ann')
  await service.createLocalPostAs('ann', 'ann', 'hello')
  expect(await service.deleteLocalAccount('ann')).toEqual({ ok: true })
  expect(rows(raw)).toBe(0)
  fill('bob')
  repo.deleteUserCascade('bob')
  expect(rows(raw)).toBe(0)
  fill('cat'); fill('dan')
  expect(repo.sweepUnverifiedUsers(7, store)).toEqual({ swept: 2 })
  expect(rows(raw)).toBe(0)
})

test('a handle that had a verified link is only for its former owner, after a rename or a deletion', async () => {
  const { p, raw, repo, service } = await setup('ann', 'bob', 'cat')
  p.save('ann', fields({ links: [A] }), undefined, T)
  p.save('bob', fields({ links: [A] }), undefined, T)
  p.markVerified('ann', A, T)
  p.markFailed('ann', A, day(1), true) // the website may still link back later

  await service.updateUserProfile('ann', { handle: 'ann2' })
  await expect(service.updateUserProfile('cat', { handle: 'ann' })).rejects.toThrow(HandleTakenError)
  await expect(repo.createLocalUser({ handle: 'ann', displayName: 'x' })).rejects.toThrow(HandleTakenError)
  await expect(repo.createRemoteUser({ handle: 'ann', displayName: 'x', feedUrl: 'https://f.test/x' })).rejects.toThrow(HandleTakenError)
  expect((await service.updateUserProfile('ann', { handle: 'ann' })).handle).toBe('ann')

  await service.deleteLocalAccount('ann')
  await expect(service.updateUserProfile('cat', { handle: 'ann' })).rejects.toThrow(HandleTakenError)

  // never verified: free at once
  await service.updateUserProfile('bob', { handle: 'bob2' })
  expect((await service.updateUserProfile('cat', { handle: 'bob' })).handle).toBe('bob')
  expect(raw.prepare(`SELECT handle, user_id FROM retired_handles`).all()).toEqual([{ handle: 'ann', user_id: 'ann' }])
})

test('a result for a link that is gone retires nothing', async () => {
  const { p, raw } = await setup('ann')
  p.markVerified('ann', A, T)
  expect(raw.prepare(`SELECT count(*) FROM retired_handles`).pluck().get()).toBe(0)
})

test('a rename clears the marks of that person only; any other edit keeps them', async () => {
  const { p, raw, service } = await setup('ann', 'bob')
  for (const id of ['ann', 'bob']) { p.save(id, fields({ links: [A] }), undefined, T); p.markVerified(id, A, T) }
  await service.updateUserProfile('ann', { handle: 'ann', displayName: 'Ann' })
  expect(p.get('ann').links[0].verified).toBe(true)
  await expect(service.updateUserProfile('ann', { handle: 'bob' })).rejects.toThrow(HandleTakenError)
  expect(p.get('ann').links[0].verified).toBe(true)
  await service.updateUserProfile('ann', { handle: 'ann2' })
  expect(raw.prepare(`SELECT user_id AS id, verified_at AS verified, checked_at AS checked FROM profile_links ORDER BY user_id`).all())
    .toEqual([{ id: 'ann', verified: null, checked: null }, { id: 'bob', verified: T, checked: T }])
})

test('migration 29 leaves the people and posts of a version 28 database as they were', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-m29-')), 'test.db')
  const raw = new Database(file)
  for (const s of MIGRATIONS.slice(0, 28).flat()) raw.exec(s)
  raw.pragma('user_version = 28')
  raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
  person(raw, 'ann'); person(raw, 'bob')
  raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at, local_only) VALUES ('p1', 'ann', 'local', 'g1', 'x', ?, ?, 0)`).run(T, T)
  raw.prepare(`INSERT INTO held_posts (id, author_id, content, created_at) VALUES ('h1', 'bob', 'y', ?)`).run(T)
  const dump = (db: Raw) => ['user', 'users', 'posts', 'held_posts'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all())
  const before = dump(raw)
  raw.close()
  const repo = await createSqliteRepository(file)
  expect(repo.raw.pragma('user_version', { simple: true })).toBe(49)
  expect(dump(repo.raw)).toEqual(before)
  expect(repo.raw.pragma('foreign_key_check')).toEqual([])
  expect(repo.profiles.get('ann')).toEqual(EMPTY)
  repo.profiles.save('ann', fields({ links: [A] }), Buffer.from('one'), T)
  repo.close()
  const again = await createSqliteRepository(file)
  expect(again.profiles.get('ann').links).toEqual([{ url: A, verified: false }])
  again.close()
})

// --- validateProfile ---------------------------------------------------------

const check = (over: Record<string, unknown>, own: string | null = 'rsc.test') => validateProfile({ ...fields(), ...over }, own)
const refused = (over: Record<string, unknown>, own?: string | null) => expect(check(over, own), JSON.stringify(over).slice(0, 80)).toEqual({ error: expect.any(String), field: Object.keys(over)[0] })
const links = (...l: string[]) => (check({ links: l }) as { ok: ProfileFields }).ok?.links

test('validateProfile trims, and counts characters, not UTF-16 units', () => {
  expect(check({ bio: ' hi ', role: ' Baker ' })).toEqual({ ok: fields({ bio: 'hi', role: 'Baker' }) })
  for (const [field, max] of [['bio', 500], ['role', 100], ['pronouns', 40], ['place', 100]] as const) {
    expect(check({ [field]: '🌱'.repeat(max) })).toEqual({ ok: fields({ [field]: '🌱'.repeat(max) }) })
    refused({ [field]: 'x'.repeat(max + 1) })
    refused({ [field]: 7 })
    refused({ [field]: undefined }) // a whole profile: nothing is emptied by leaving it out
    for (const c of ['\u202E', '\u200B', '\u2066', '\u0000', '\t']) refused({ [field]: `a${c}b` })
  }
})

test('line breaks only in the bio, stored as \\n', () => {
  expect(check({ bio: 'a\r\nb\n\nc' })).toEqual({ ok: fields({ bio: 'a\nb\n\nc' }) })
  // counted as stored: a browser sends CRLF
  expect(check({ bio: 'a\r\n'.repeat(249) + 'bc' })).toHaveProperty('ok')
  for (const f of ['role', 'pronouns', 'place']) refused({ [f]: 'a\nb' })
})

test('links: http(s) on a public name, no credentials, stored in parsed form, 10 at most', () => {
  expect(links(' https://A.test ', 'http://a.test/x', '')).toEqual([A, 'http://a.test/x'])
  expect(links(A, 'https://a.test', 'HTTPS://A.TEST/')).toEqual([A])
  for (const l of ['http://x', 'javascript:alert(1)', 'data:text/html,x', 'ftp://a.test/', 'a.test', 'https://me:pw@a.test/', 'https://me@a.test/', 'https://a.test/\u202Ex', 7, null]) refused({ links: [l] })
  refused({ links: 'https://a.test/' })
  refused({ links: undefined })
  const many = Array.from({ length: 11 }, (_, i) => `https://a.test/${i}`)
  expect(links(...many.slice(0, 10), many[0])).toHaveLength(10)
  refused({ links: many })
  const long = (n: number) => A + 'x'.repeat(n - A.length)
  expect(links(long(2048))).toHaveLength(1)
  refused({ links: [long(2049)] })
  refused({ links: [A + 'é'.repeat(1000)] }) // longer once encoded
})

test('links to this instance are refused, in any spelling', () => {
  for (const l of ['https://rsc.test/u/bob', 'http://rsc.test/', 'https://www.rsc.test/', 'https://RSC.test:8443/', 'https://rsc.test./']) refused({ links: [l] })
  for (const own of ['www.rsc.test', 'rsc.test:3000', 'RSC.test']) refused({ links: ['https://rsc.test/'] }, own)
  expect(links('https://notrsc.test/', 'https://blog.rsc.test/')).toHaveLength(2)
  expect(check({ links: ['https://rsc.test/'] }, null)).toHaveProperty('ok')
})

test('2 MB of hostile text is refused quickly', () => {
  const start = performance.now()
  const n = 2 * 1024 * 1024
  for (const v of [' '.repeat(n) + 'x', '\r'.repeat(n) + 'x', '\r\n'.repeat(n / 2) + 'x', 'x' + ' '.repeat(n) + 'x']) refused({ bio: `x${v}` })
  refused({ links: ['https://' + 'a.'.repeat(n / 2) + 'test/'] })
  check({ links: Array(n / 16).fill('https://a.test/') })
  expect(performance.now() - start).toBeLessThan(10_000) // seconds would be minutes if a pattern were not linear
})

test('a host is a name with a dot in it, however many dots end it', () => {
  refused({ links: ['https://rsc.test../'] })
  for (const l of ['https://localhost./', 'https://localhost../', 'https://.test/']) refused({ links: [l] })
})

// RUNNING.md, "Going back": the step for a database the previous image must open.
test('back to version 28 and forward again keeps the profiles', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = await createSqliteRepository(file)
  person(first.raw, 'ann')
  first.profiles.save('ann', fields({ bio: 'kept' }), null, T)
  first.raw.pragma('user_version = 28')
  first.raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.pragma('user_version', { simple: true })).toBe(49)
  expect(again.profiles.get('ann').bio).toBe('kept')
  again.raw.close()
})
