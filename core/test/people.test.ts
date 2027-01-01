import { test, expect } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'

const T = '2026-12-28T00:00:00.000Z'
type Raw = InstanceType<typeof Database>
function person(raw: Raw, id: string, opts: { guest?: boolean; login?: boolean } = {}) {
  const auth = opts.login === false ? null : `auth-${id}`
  if (auth) raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, ?)`).run(auth, id, `${id}@x.test`, T, T, opts.guest ? 1 : 0)
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id) VALUES (?, 'local', ?, ?, ?, ?)`).run(id, id, id, T, auth)
}

test('a new person waits; approval, the setting, or having no login makes them visible', async () => {
  const repo = await createSqliteRepository(':memory:')
  person(repo.raw, 'new'); person(repo.raw, 'system', { login: false })
  expect(repo.people.isVisible('new')).toBe(false)
  expect(repo.people.isWaitingAuthUser('auth-new')).toBe(true)
  expect(repo.people.isWaitingAuthUser('auth-without-a-row')).toBe(true)
  expect(repo.people.isVisible('system')).toBe(true)
  await repo.setSetting('approval', 'off')
  expect(repo.people.isVisible('new')).toBe(true)
  await repo.setSetting('approval', 'on')
  expect(repo.people.isVisible('new')).toBe(false)
  repo.people.stampApproved('new', T)
  expect(repo.people.isVisible('new')).toBe(true)
})

test('at most 10 posts wait, only their author can delete them, and they go with the account', async () => {
  const repo = await createSqliteRepository(':memory:')
  person(repo.raw, 'a'); person(repo.raw, 'b')
  const hold = (n: number) => repo.people.hold({ authorId: 'a', content: `p${n}`, replyToId: null, now: T })
  for (let i = 0; i < 10; i++) expect(hold(i)).toBe('held')
  expect(hold(10)).toBe('full')
  expect(repo.people.hold({ authorId: 'b', content: 'b0', replyToId: null, now: T })).toBe('held') // the limit is per person
  const held = repo.people.listHeld('a')
  expect(held.map((h) => h.content)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'])
  expect(repo.people.deleteHeld('b', held[0].id)).toBe(false)
  expect(repo.people.deleteHeld('a', held[0].id)).toBe(true)
  repo.deleteUserCascade('a')
  expect(repo.raw.prepare('SELECT author_id FROM held_posts').pluck().all()).toEqual(['b'])
})

test('migration 28 approves exactly the people who have a public post', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-m28-')), 'test.db')
  const raw = new Database(file)
  for (const s of MIGRATIONS.slice(0, 27).flat()) raw.exec(s)
  raw.pragma('user_version = 27')
  raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
  for (const id of ['poster', 'sleeper']) person(raw, id)
  person(raw, 'guest-poster', { guest: true }); person(raw, 'guest-idle', { guest: true })
  for (const id of ['poster', 'guest-poster']) {
    raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at, local_only) VALUES (?, ?, 'local', ?, 'x', ?, ?, ?)`).run(`p-${id}`, id, `g-${id}`, T, T, id === 'guest-poster' ? 1 : 0)
  }
  raw.close()
  const repo = await createSqliteRepository(file)
  expect(repo.raw.pragma('user_version', { simple: true })).toBe(52)
  expect(repo.raw.prepare(`SELECT id FROM users WHERE approved_at IS NOT NULL ORDER BY id`).pluck().all()).toEqual(['guest-poster', 'poster'])
  expect(repo.raw.pragma('foreign_key_check')).toEqual([])
})
