import { test, expect, vi, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { peoplePublic } from '../src/logical/peers.ts'
import { makeTestApp } from './approval-helper.ts'

const T = '2026-12-29T00:00:00.000Z'
const FIELDS = { bio: '', role: '', pronouns: '', place: '', links: [] as string[] }
type Raw = InstanceType<typeof Database>

afterEach(() => { vi.useRealTimers() })

function person(raw: Raw, id: string, { anon = 0, approved = true, name = id }: { anon?: 0 | 1 | null; approved?: boolean; name?: string } = {}) {
  raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, ?)`).run(`auth-${id}`, id, `${id}@mail.test`, T, T, anon)
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(id, id, name, T, `auth-${id}`, approved ? T : null)
}
const handles = (raw: Raw) => peoplePublic(raw).map((p) => p.handle)

test('GET /people: seven fields, no session, five minutes in caches', async () => {
  const { app, repo } = await makeTestApp()
  person(repo.raw, 'bo'); person(repo.raw, 'ann', { name: 'Ann B' })
  repo.profiles.save('ann', { ...FIELDS, role: 'Baker', pronouns: 'she/her', bio: ` one\n\n two  ${'word '.repeat(60)}`, place: 'Ghent', links: ['https://a.test/', 'https://b.test/'] }, Buffer.from('x'), T)
  const res = await app.request('/people')
  expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'public, max-age=300'])
  const text = await res.text()
  expect(text).not.toMatch(/mail\.test|Baker|she\/her/)
  const { people } = JSON.parse(text)
  expect(people).toEqual([
    { handle: 'ann', displayName: 'Ann B', avatar: expect.stringMatching(/^[0-9a-f]{16}$/), bio: expect.stringMatching(/^one two word .*…$/), link: 'https://a.test/', verified: false, place: 'Ghent' },
    { handle: 'bo', displayName: 'bo', avatar: null, bio: '', link: null, verified: false, place: '' },
  ])
  expect([...people[0].bio].length).toBeLessThanOrEqual(150)
  repo.profiles.markVerified('ann', 'https://b.test/', T)
  expect(peoplePublic(repo.raw)[0]).toMatchObject({ link: 'https://b.test/', verified: true })
})

test('only registered people whom everyone may see', async () => {
  const t = await makeTestApp()
  const { raw } = t.repo
  person(raw, 'ann'); person(raw, 'old', { anon: null }); person(raw, 'gone'); person(raw, 'banned')
  person(raw, 'guest', { anon: 1 }); person(raw, 'waiting', { approved: false })
  await t.repo.createLocalUser({ handle: 'nobody', displayName: 'No login' })
  await t.repo.createRemoteUser({ handle: 'blog', displayName: 'A blog', feedUrl: 'https://blog.test/feed' })
  expect(handles(raw)).toEqual(['ann', 'banned', 'gone', 'old'])
  await t.service.deleteLocalAccount('gone')
  await t.service.banPerson('banned', false, { feeds: false })
  expect(handles(raw)).toEqual(['ann', 'old'])
  await t.repo.setSetting('approval', 'off')
  expect(handles(raw)).toEqual(['ann', 'old', 'waiting'])
})

test('at most 5,000 people and 4 MB', async () => {
  const { app, repo } = await makeTestApp()
  repo.raw.transaction(() => { for (let i = 0; i < 5001; i++) person(repo.raw, `p${String(i).padStart(4, '0')}`) })()
  expect(handles(repo.raw)).toHaveLength(5000)
  expect(handles(repo.raw).at(-1)).toBe('p4999')
  repo.raw.prepare(`UPDATE users SET display_name = ?`).run('é"'.repeat(1000)) // 4,000 bytes each as JSON
  const body = await (await app.request('/people')).text()
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(4_000_000)
  expect(Buffer.byteLength(body)).toBeGreaterThan(3_990_000)
  expect(JSON.parse(body).people[0].handle).toBe('p0000')
})

test('GET /people keeps its answer for a minute', async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const { app, repo } = await makeTestApp()
  person(repo.raw, 'ann')
  const names = async () => (await (await app.request('/people')).json()).people.map((p: { handle: string }) => p.handle)
  expect(await names()).toEqual(['ann'])
  person(repo.raw, 'bo')
  vi.advanceTimersByTime(59_000)
  expect(await names()).toEqual(['ann'])
  vi.advanceTimersByTime(1_000)
  expect(await names()).toEqual(['ann', 'bo'])
})

test('GET /people/:host/:handle: someone on a site connected both ways, while it is', async () => {
  const { app, repo } = await makeTestApp()
  const { raw } = repo
  const cat = { handle: 'cat', displayName: 'Cat', avatar: null, bio: 'hi', link: null, verified: false, place: '' }
  raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES ('s', 'https://peer.test/users/rss.xml', 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(T)
  raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES ('s', 'approved', ?, ?)`).run(T, T)
  const mutualAt = (hoursAgo: number) => raw.prepare(`INSERT OR REPLACE INTO peer_sites (origin, mutual_at, people_at, people) VALUES ('https://peer.test', @at, @at, @people)`).run({ at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), people: JSON.stringify([cat]) })
  const status = async (path: string) => (await app.request(path)).status
  mutualAt(1)
  const res = await app.request('/people/PEER.test/Cat')
  expect([res.status, await res.json()]).toEqual([200, { ...cat, origin: 'https://peer.test', site: 'peer.test' }])
  for (const path of ['/people/peer.test/dog', '/people/other.test/cat', '/people/%5B/cat']) expect([path, await status(path)]).toEqual([path, 404])
  mutualAt(25)
  expect(await status('/people/peer.test/cat')).toBe(404)
  mutualAt(1)
  raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  expect(await status('/people/peer.test/cat')).toBe(404)
})

test('migration 30: everybody who is here has seen everything, and it runs again after going back', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-m30-')), 'test.db')
  const raw = new Database(file)
  for (const s of MIGRATIONS.slice(0, 29).flat()) raw.exec(s)
  raw.pragma('user_version = 29')
  raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
  person(raw, 'ann')
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('r', 'remote', 'r', 'r', ?)`).run(T)
  raw.close()
  const first = await createSqliteRepository(file)
  const seen = first.raw.prepare('SELECT user_id AS id, seen_at AS at FROM for_you_seen').all()
  expect(seen).toEqual([{ id: 'ann', at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) }])
  first.raw.pragma('user_version = 29')
  first.raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.prepare('SELECT user_id AS id, seen_at AS at FROM for_you_seen').all()).toEqual(seen)
  again.raw.close()
})
