import { test, expect } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'txc-mig-')), 'test.db')
}

test('a fresh database migrates to the current version and works', async () => {
  const file = tempDb()
  const repo = await createSqliteRepository(file)
  const u = await repo.createLocalUser({ handle: 'alice', displayName: 'Alice' })
  expect(repo.raw.prepare(`SELECT COUNT(*) AS n FROM posts`).get()).toEqual({ n: 0 })
  expect(u.handle).toBe('alice')
  const raw = new Database(file, { readonly: true })
  expect(raw.pragma('user_version', { simple: true })).toBe(51)
  raw.close()
})

test('the WAL is size-capped so a write burst cannot leave a giant file behind', async () => {
  // Regression: with no journal_size_limit (default -1) the WAL grows unbounded and
  // never shrinks while the app holds readers — a heavy instance grew a 2.1GB WAL
  // that stalled the event loop. A file DB uses WAL; assert the cap is applied.
  const file = tempDb()
  const repo = await createSqliteRepository(file)
  // journal_mode is persisted in the DB header; journal_size_limit is per-connection,
  // so it must be read on the repo's OWN connection, not a fresh one.
  expect(repo.raw.pragma('journal_mode', { simple: true })).toBe('wal')
  expect(repo.raw.pragma('journal_size_limit', { simple: true })).toBe(67108864)
  repo.close()
})

test('reopening an already-current database is a no-op', async () => {
  const file = tempDb()
  const first = await createSqliteRepository(file)
  await first.createLocalUser({ handle: 'alice', displayName: 'Alice' })
  const second = await createSqliteRepository(file)
  expect((await second.getUserByHandle('alice'))?.handle).toBe('alice')
})

test('a version-0 database that already has tables fails fast', async () => {
  const file = tempDb()
  const raw = new Database(file)
  raw.exec('CREATE TABLE users (id text)')
  raw.close()
  await expect(createSqliteRepository(file)).rejects.toThrow(/pre-migration database/)
})

test('a database stamped newer than this build fails fast', async () => {
  const file = tempDb()
  const raw = new Database(file)
  raw.pragma('user_version = 99')
  raw.close()
  await expect(createSqliteRepository(file)).rejects.toThrow(/newer than this build/)
})

test('migration 8: better-auth tables + users.auth_user_id unique link', async () => {
  const repo = await createSqliteRepository(':memory:')
  const names = repo.raw.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[]
  for (const t of ['user', 'session', 'account', 'verification']) {
    expect(names.map((n) => n.name)).toContain(t)
  }
  const a = await repo.createLocalUser({ handle: 'a', displayName: 'a', authUserId: 'auth-1' })
  expect(a.authUserId).toBe('auth-1')
  // UNIQUE: a second core user may not claim the same auth user
  await expect(repo.createLocalUser({ handle: 'b', displayName: 'b', authUserId: 'auth-1' })).rejects.toThrow()
  // multiple NULLs are fine (remote feeds never link)
  await repo.createRemoteUser({ handle: 'r1', displayName: 'r1', feedUrl: 'http://e.example/f' })
  await repo.createRemoteUser({ handle: 'r2', displayName: 'r2', feedUrl: 'http://e.example/g' })
  await expect(repo.createRemoteUser({ handle: 'r3', displayName: 'r3', feedUrl: 'http://e.example/g' })).rejects.toThrow() // migration 11
})

// Both kinds of database from before August 2026: too old for the repairs that are gone, and
// migrated, but with content that was never converted.
test.each([
  [22, ''],
  [MIGRATIONS.length, `INSERT INTO users (id, kind, handle, display_name, feed_url, created_at) VALUES ('r', 'remote', 'r', 'r', 'https://r.test/f', '2026-01-01')`],
  [30, `INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('u', 'local', 'u', 'u', '2026-01-01');
        INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at) VALUES ('p', 'u', 'local', 'g', 'kept', '2026-01-01', '2026-01-01')`],
])('a database from before August 2026 (version %i) is refused and left as it is', async (version, content) => {
  const file = tempDb()
  const raw = version === MIGRATIONS.length ? (await createSqliteRepository(file)).raw : new Database(file)
  if (version < MIGRATIONS.length) for (const stmt of MIGRATIONS.slice(0, version).flat()) raw.exec(stmt)
  raw.exec(content)
  raw.pragma(`user_version = ${version}`)
  const dump = (db: InstanceType<typeof Database>) => [db.pragma('user_version'), db.serialize().length, db.prepare(`SELECT sql FROM sqlite_master`).all(),
    db.prepare('SELECT * FROM users').all(), db.prepare('SELECT * FROM posts').all(), db.prepare('SELECT * FROM logical_activation_v2').all()]
  const before = dump(raw)
  raw.close()
  await expect(createSqliteRepository(file)).rejects.toThrow(/before August 2026\. Start it once with commit 764473e/)
  const after = new Database(file, { readonly: true })
  expect(dump(after)).toEqual(before)
  after.close()
})
