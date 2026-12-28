# Approval, Bans and Reserved Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing a new person writes is public or federated until an admin approves the person once, and a removed spammer's address can be banned.

**Architecture:** Waiting posts live in their own `held_posts` table, which no public read path knows. One new storage class, `SqlitePeople` (`repo.people`, next to the existing `repo.sources`), owns approval, held posts, review and bans. One SQL predicate decides whether a person is publicly visible.

**Tech Stack:** Hono, better-sqlite3, better-auth, SvelteKit (Svelte 5 runes), vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-28-approval-and-bans-design.md` rev 3. **Branch:** `feat/spam-limits`, already holding the posting limits. Nothing is deployed until this plan is done.

## Global Constraints

- `core/src` runs on Node type stripping: no parameter properties, no enums, `.ts` in import paths.
- Settings live in `instance_settings`. Approval is on unless `approval` = `'off'`.
- At most 10 posts wait per person. Exact text: "You already have 10 posts waiting for review."
- Refusal for feeds and keys, exact text: "available once your account is approved".
- Banned sign-up, exact text: "Registration isn't available for this address."
- Per person and hour: 5 renames, 60 follows. All guests together: 60 of each.
- Reserved words: admin, administrator, mod, moderator, support, help, root, system, staff, official, security.
- Core route tasks: use the project `hono` skill. Web tasks: `ui-ux-pro-max`, `svelte-runes`, and `design-system/rsc/MASTER.md`; no raw hex; every form works without JavaScript; `{@html}` only through `PostBody.svelte`.
- Never `git add -A`; stage explicit paths. No attribution lines in commits.
- Commands run from the worktree root. Core: `(cd core && npx vitest run test/<file>)`, `(cd core && npx tsc --noEmit)`. Web: `(cd web && env -u CORE_API_URL npx vitest run)`, `(cd web && npx svelte-check --tsconfig ./tsconfig.json --threshold error)`. vitest passes on type errors, so always run the type check too.

**Reviewed:** rev 2. A reviewer applied Tasks 1-7 to a scratch copy: the code compiled and every new test passed. Its 13 findings are folded in; code changed since then has not been run.

## Refinements to the spec, found while planning

1. **Only a person with a login can wait.** A `users` row with no `auth_user_id` (old system accounts, most test seeds) can never sign in, so it counts as visible and never waits.
2. **The post gate is a new `service.submitPost`,** called by both create routes. `createLocalPostAs` stays the plain publishing step, which about 20 test files use directly.
3. **`/handles/:handle` needs no change:** it reads reserved publisher handles, not people.

## Files

| File | Responsibility |
|---|---|
| `core/src/storage/person-visible.ts` (new) | The one visibility predicate, as SQL |
| `core/src/storage/people-sqlite.ts` (new) | Approval, held posts, review list, bans |
| `core/src/domain/bans.ts` (new) | Address normalising and matching (pure) |
| `core/src/domain/reserved-names.ts` (new) | Reserved-word check (pure) |
| `core/src/api/post-limit.ts` | Gains the shared `writeLimit` and the rename/follow limits |
| `core/src/api/review-routes.ts` (new) | `/admin/review`, `/admin/people`, `/admin/bans` |
| `core/src/review-mail.ts` (new) | The daily mail |
| `web/src/routes/admin/review/`, `web/src/routes/admin/bans/` (new) | Admin pages |

---

### Task 1: Migration 28 and held posts

**Files:**
- Create: `core/src/storage/person-visible.ts`, `core/src/storage/people-sqlite.ts`
- Modify: `core/src/storage/sqlite.ts` (constructor, end of `MIGRATIONS`), `core/src/domain/repository.ts`
- Modify tests: `core/test/migrations.test.ts`, `core/test/logical-schema.test.ts` (`toBe(27)` → `toBe(28)`)
- Test: `core/test/people.test.ts`

**Interfaces:**
- Produces: `personVisibleSql(alias: string): string`; `repo.people: SqlitePeople` with `isVisible(userId: string): boolean`, `isWaitingAuthUser(authUserId: string): boolean`, `stampApproved(userId: string, now: string): void`, `hold(input: { authorId: string; content: string; replyToId: string | null; now: string }): 'held' | 'full'`, `listHeld(authorId: string): HeldPost[]`, `deleteHeld(authorId: string, id: string): boolean`, `write<T>(fn: () => T): T`; `interface HeldPost { id: string; content: string; inReplyToId: string | null; createdAt: string }`; `MAX_HELD = 10`.

- [ ] **Step 1: Write the failing test** — `core/test/people.test.ts`

```ts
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
  const held = repo.people.listHeld('a')
  expect(held.map((h) => h.content)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'])
  expect(repo.people.deleteHeld('b', held[0].id)).toBe(false)
  expect(repo.people.deleteHeld('a', held[0].id)).toBe(true)
  repo.deleteUserCascade('a')
  expect(repo.raw.prepare('SELECT count(*) FROM held_posts').pluck().get()).toBe(0)
})

test('migration 28 approves exactly the people who have a public post', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-m28-')), 'test.db')
  const raw = new Database(file)
  for (const s of MIGRATIONS.slice(0, 27).flat()) raw.exec(s)
  raw.pragma('user_version = 27')
  for (const id of ['poster', 'sleeper']) person(raw, id)
  person(raw, 'guest-poster', { guest: true }); person(raw, 'guest-idle', { guest: true })
  for (const id of ['poster', 'guest-poster']) {
    raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at, local_only) VALUES (?, ?, 'local', ?, 'x', ?, ?, 0)`).run(`p-${id}`, id, `g-${id}`, T, T)
  }
  raw.close()
  const repo = await createSqliteRepository(file)
  expect(repo.raw.pragma('user_version', { simple: true })).toBe(28)
  expect(repo.raw.prepare(`SELECT id FROM users WHERE approved_at IS NOT NULL ORDER BY id`).pluck().all()).toEqual(['guest-poster', 'poster'])
  expect(repo.raw.pragma('foreign_key_check')).toEqual([])
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `(cd core && npx vitest run test/people.test.ts)`
Expected: FAIL, `Cannot read properties of undefined (reading 'isVisible')` and user_version 27.

- [ ] **Step 3: Implement**

`core/src/storage/person-visible.ts`:

```ts
// The one rule for whether a person's name or handle may be shown to others (spec
// 2026-12-28-approval-and-bans §3): approved, or approval is off, or nobody can sign
// in as them. `alias` is a `users` row in the surrounding query. Remote rows pass.
export const personVisibleSql = (alias: string): string =>
  `(${alias}.kind <> 'local' OR ${alias}.auth_user_id IS NULL OR ${alias}.approved_at IS NOT NULL
    OR EXISTS (SELECT 1 FROM instance_settings WHERE key = 'approval' AND value = 'off'))`
```

`core/src/storage/people-sqlite.ts`:

```ts
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { personVisibleSql } from './person-visible.ts'

export const MAX_HELD = 10

export interface HeldPost { id: string; content: string; inReplyToId: string | null; createdAt: string }

// People and their standing: approval, posts waiting for it, review, bans.
export class SqlitePeople {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  // One transaction for work that spans stores; nested writes become savepoints.
  write<T>(fn: () => T): T {
    return this.raw.transaction(fn).immediate()
  }

  isVisible(userId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${personVisibleSql('u')}`).get(userId) !== undefined
  }

  // Keyed by login: a signed-in account may have no `users` row yet, which waits too.
  isWaitingAuthUser(authUserId: string): boolean {
    const off = this.raw.prepare(`SELECT 1 FROM instance_settings WHERE key = 'approval' AND value = 'off'`).get()
    if (off) return false
    return this.raw.prepare(`SELECT 1 FROM users WHERE auth_user_id = ? AND approved_at IS NOT NULL`).get(authUserId) === undefined
  }

  stampApproved(userId: string, now: string): void {
    // Read first: sessionAuth calls this on every admin request.
    if (!this.raw.prepare(`SELECT 1 FROM users WHERE id = ? AND approved_at IS NULL`).get(userId)) return
    this.raw.prepare(`UPDATE users SET approved_at = ? WHERE id = ? AND approved_at IS NULL`).run(now, userId)
  }

  hold(input: { authorId: string; content: string; replyToId: string | null; now: string }): 'held' | 'full' {
    return this.write(() => {
      const n = this.raw.prepare(`SELECT count(*) FROM held_posts WHERE author_id = ?`).pluck().get(input.authorId) as number
      if (n >= MAX_HELD) return 'full'
      this.raw.prepare(`INSERT INTO held_posts (id, author_id, content, in_reply_to_id, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(randomUUID(), input.authorId, input.content, input.replyToId, input.now)
      return 'held'
    })
  }

  // rowid breaks ties: two posts can share a millisecond.
  listHeld(authorId: string): HeldPost[] {
    return this.raw.prepare(
      `SELECT id, content, in_reply_to_id AS inReplyToId, created_at AS createdAt FROM held_posts WHERE author_id = ? ORDER BY created_at, rowid`,
    ).all(authorId) as HeldPost[]
  }

  deleteHeld(authorId: string, id: string): boolean {
    return this.raw.prepare(`DELETE FROM held_posts WHERE id = ? AND author_id = ?`).run(id, authorId).changes > 0
  }
}
```

`core/src/storage/sqlite.ts`: import `SqlitePeople`; below `readonly sources` add `readonly people: SqlitePeople`; in the constructor add `this.people = new SqlitePeople(sqlite)`. Append to `MIGRATIONS`:

```ts
  // Migration 28 (2026-12-28, spec approval-and-bans): new people wait for approval.
  // Whoever already has a public post counts as approved; everyone else waits.
  // in_reply_to_id has no FK: a waiting reply must not block its target's deletion.
  [
    `ALTER TABLE users ADD COLUMN approved_at TEXT`,
    `UPDATE users SET approved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE kind = 'local' AND EXISTS (SELECT 1 FROM posts p WHERE p.author_id = users.id AND p.source = 'local')`,
    `CREATE TABLE held_posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      in_reply_to_id TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX held_posts_author_idx ON held_posts(author_id)`,
    `CREATE TABLE bans (
      kind TEXT NOT NULL CHECK (kind IN ('email', 'domain')),
      value TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (kind, value)
    )`,
  ],
```

`core/src/domain/repository.ts`: `import type { SqlitePeople } from '../storage/people-sqlite.ts'` and add `readonly people: SqlitePeople` as the first member of `Repository`.

- [ ] **Step 4: Run tests and type check**

Run: `sed -i 's/toBe(27)/toBe(28)/' core/test/migrations.test.ts core/test/logical-schema.test.ts; (cd core && npx vitest run && npx tsc --noEmit)`
Expected: all pass. `deletion.test.ts` builds a version-26 database and migrates to the newest, so it still passes.

- [ ] **Step 5: Commit**

```bash
git add core/src/storage/person-visible.ts core/src/storage/people-sqlite.ts core/src/storage/sqlite.ts core/src/domain/repository.ts core/test/people.test.ts core/test/migrations.test.ts core/test/logical-schema.test.ts
git commit -m "feat(core): approval state, held posts and bans tables (migration 28)"
```

---

### Task 2: New people's posts wait

**Files:**
- Modify: `core/src/domain/service.ts`, `core/src/api/auth.ts` (`UserDirectory`, `sessionAuth`), `core/src/api/app.ts` (`POST /posts`, `GET /me`, settings, held routes), `core/src/api/logical-routes/personal.ts` (`POST /me/posts`), `core/src/smoke.ts`
- Modify tests that post as signed-in people: `admin-api-routes`, `api-follows`, `api-threading`, `api`, `auth`, `federation-threading`, `logical-reply-target`, `moderation`, `personal-api-routes`, `posts-edit`, `revisions`, `spam-limits`, `admin-settings` (all `core/test/*.test.ts`)
- Test: `core/test/approval.test.ts`

**Interfaces:**
- Consumes: `repo.people` (Task 1).
- Produces: `service.submitPost(author: User, content: string, replyTo?: Post): Promise<SubmitResult>` with `type SubmitResult = { kind: 'published'; post: PostWithAuthor } | { kind: 'held' } | { kind: 'full' }`; `service.people` (= `repo.people`); `GET /me` gains `isWaiting: boolean`; `GET /me/held-posts` → `{ posts: HeldPost[] }`; `DELETE /me/held-posts/:id`; settings field `approvalRequired: boolean`, also in `readSwitches` and `/instance/config`; test helper `makeTestApp()` exported from `core/test/approval-helper.ts`.

- [ ] **Step 1: Write the helper and the failing test**

`core/test/approval-helper.ts`:

```ts
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { createApp } from '../src/api/app.ts'
import { makeAuth, fakeMailer, uniqueIp, registeredSession, anonSession } from './auth-helper.ts'

export const PUB = 'https://rsc.test'
export async function makeTestApp() {
  const repo = await createSqliteRepository(':memory:')
  const bus = createEventBus()
  const db = createDatabaseContext(repo.raw)
  const store = createLogicalStore(db)
  const service = createService(repo, bus, PUB, store)
  const { sent, mailer } = fakeMailer()
  const adminEmails = new Set(['boss@x.test'])
  const auth = makeAuth(repo, mailer, false, adminEmails)
  const app = createApp({
    service, bus, token: 'secret', auth, users: repo, adminEmails,
    feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(repo, PUB), repo: repo.sources },
    logical: { store, acquisition: createAcquisition({ db }) },
  })
  const send = (method: string, path: string, cookie = '', body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const me = async (cookie: string) => (await (await send('GET', '/me', cookie)).json()) as { user: { id: string; handle: string; displayName: string }; isWaiting: boolean }
  return {
    app, repo, bus, db, store, service, auth, sent, mailer, send, me,
    guest: () => anonSession(app),
    register: (email: string) => registeredSession(app, email, repo),
    admin: () => registeredSession(app, 'boss@x.test', repo),
  }
}
```

`core/test/approval.test.ts`:

```ts
import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'

test('a newcomer’s post is held: 202, visible to them, nowhere public, and no peer is pinged', async () => {
  const t = await makeTestApp()
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  for (const cookie of [await t.guest(), await t.register('new@x.test')]) {
    const res = await t.send('POST', '/posts', cookie, { content: 'BUY-PILLS' })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ held: true })
    expect((await t.me(cookie)).isWaiting).toBe(true)
    const own = (await (await t.send('GET', '/me/held-posts', cookie)).json()) as { posts: { id: string; content: string }[] }
    expect(own.posts.map((p) => p.content)).toEqual(['BUY-PILLS'])
  }
  for (const path of ['/timeline', '/timeline?origin=local', '/users/rss.xml']) {
    expect(await (await t.app.request(path)).text()).not.toContain('BUY-PILLS')
  }
  expect(t.repo.raw.prepare('SELECT count(*) FROM posts').pluck().get()).toBe(0)
  expect(pings).toBe(0)
})

test('the 11th waiting post is refused; deleting one makes room', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('new@x.test')
  for (let i = 0; i < 10; i++) expect((await t.send('POST', '/posts', cookie, { content: `p${i}` })).status).toBe(202)
  const full = await t.send('POST', '/posts', cookie, { content: 'p10' })
  expect(full.status).toBe(409)
  expect(await full.json()).toEqual({ error: 'You already have 10 posts waiting for review.' })
  const { posts } = (await (await t.send('GET', '/me/held-posts', cookie)).json()) as { posts: { id: string }[] }
  const other = await t.register('other@x.test')
  expect((await t.send('DELETE', `/me/held-posts/${posts[0].id}`, other)).status).toBe(404)
  expect((await t.send('DELETE', `/me/held-posts/${posts[0].id}`, cookie)).status).toBe(200)
  expect((await t.send('POST', '/posts', cookie, { content: 'p10' })).status).toBe(202)
})

test('an admin never waits', async () => {
  const t = await makeTestApp()
  const cookie = await t.admin()
  expect((await t.me(cookie)).isWaiting).toBe(false)
  expect((await t.send('POST', '/posts', cookie, { content: 'hi' })).status).toBe(201)
})

test('with approval off a post publishes and approves its author, who then never waits', async () => {
  const t = await makeTestApp()
  const cookie = await t.guest()
  await t.repo.setSetting('approval', 'off')
  expect((await t.send('POST', '/posts', cookie, { content: 'one' })).status).toBe(201)
  await t.repo.setSetting('approval', 'on')
  expect((await t.send('POST', '/posts', cookie, { content: 'two' })).status).toBe(201)
  expect((await t.send('POST', '/posts', await t.guest(), { content: 'three' })).status).toBe(202)
})

test('the approval switch is on by default and set by an admin', async () => {
  const t = await makeTestApp()
  const cookie = await t.admin()
  const NUM = { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50 }
  const read = async () => ((await (await t.send('GET', '/admin/settings', cookie)).json()) as { approvalRequired: boolean }).approvalRequired
  expect(await read()).toBe(true)
  expect((await t.send('PATCH', '/admin/settings', cookie, { ...NUM, approvalRequired: 'no' })).status).toBe(400)
  expect((await t.send('PATCH', '/admin/settings', cookie, { ...NUM, approvalRequired: false })).status).toBe(200)
  expect(await read()).toBe(false)
})
```

- [ ] **Step 2: Run to see it fail**

Run: `(cd core && npx vitest run test/approval.test.ts)`
Expected: FAIL, posts answer 201 instead of 202.

- [ ] **Step 3: Implement**

`core/src/domain/service.ts` — export the type above `createService`, and add inside the returned object, after `createLocalPostAs`. `createService` must keep a reference to its own object, so change `return {` to `const service = {` and end with `return service`:

```ts
export type SubmitResult = { kind: 'published'; post: PostWithAuthor } | { kind: 'held' } | { kind: 'full' }
```
```ts
    people: repo.people,
    // What the create routes call. A person who is not approved writes into the
    // waiting list instead; publishing (approval off) approves them, so whoever has a
    // public post is always approved.
    async submitPost(author: User, content: string, replyTo?: Post): Promise<SubmitResult> {
      const now = new Date().toISOString()
      if (!repo.people.isVisible(author.id)) {
        return { kind: repo.people.hold({ authorId: author.id, content, replyToId: replyTo?.id ?? null, now }) }
      }
      const post = await service.createLocalPostAs(author.handle, author.displayName, content, replyTo)
      repo.people.stampApproved(author.id, now)
      return { kind: 'published', post }
    },
```

`core/src/api/auth.ts` — add `people: { stampApproved(userId: string, now: string): void; isWaitingAuthUser(authUserId: string): boolean }` to `UserDirectory`. In `sessionAuth`, after `c.set('isAdmin', …)`:

```ts
    if (c.get('isAdmin')) users.people.stampApproved(c.get('coreUser').id, new Date().toISOString())
```

`core/src/api/app.ts` — replace the two lines from `const post = await service.createLocalPostAs(` to `return c.json({ post }, 201)` in `POST /posts`, and the same two in `personal.ts` `POST /me/posts`, with:

```ts
    const result = await service.submitPost(me, content, replyTarget)
    if (result.kind === 'held') return c.json({ held: true }, 202)
    if (result.kind === 'full') return c.json({ error: 'You already have 10 posts waiting for review.' }, 409)
    return c.json({ post: result.post }, 201)
```

`GET /me` in `app.ts`, and the held routes right after it:

```ts
  app.get('/me', authed, (c) => c.json({
    user: c.get('coreUser'), isAnonymous: c.get('sessionIsAnonymous'), isAdmin: c.get('isAdmin'),
    isWaiting: !service.people.isVisible(c.get('coreUser').id),
  }))
  app.get('/me/held-posts', authed, (c) => c.json({ posts: service.people.listHeld(c.get('coreUser').id) }))
  app.delete('/me/held-posts/:id', authed, (c) =>
    service.people.deleteHeld(c.get('coreUser').id, c.req.param('id') ?? '') ? c.json({ ok: true }) : c.json({ error: 'unknown post' }, 404))
```

Settings in `app.ts`: `readSwitches` gains `approvalRequired: (await getSetting('approval')) !== 'off',`; the `PATCH` destructuring gains `approvalRequired`; next to the two existing checks and writes:

```ts
    if (approvalRequired !== undefined && typeof approvalRequired !== 'boolean') return c.json({ error: 'approvalRequired invalid' }, 400)
```
```ts
    if (approvalRequired !== undefined) await service.setSetting('approval', approvalRequired ? 'on' : 'off')
```

`core/src/smoke.ts`: `if (post.status !== 201 && post.status !== 202) throw …` (a fresh instance holds a guest's post).

- [ ] **Step 4: Point the older tests at what they test**

They cover posting, editing and threading, not approval. In each file listed above, right after every `createSqliteRepository(':memory:')` whose app receives HTTP posts, add:

```ts
  await repo.setSetting('approval', 'off') // approval has its own tests (approval.test.ts)
```

In `admin-settings.test.ts` instead extend the constant: `const OPEN = { guestPosting: true, registrationOpen: true, approvalRequired: true }`. Fix `/me` and `/instance/config` equality assertions that now miss the new field by adding the field, never by loosening the assertion.

- [ ] **Step 5: Run everything, then commit**

Run: `(cd core && npx vitest run && npx tsc --noEmit)` — expected: all pass.

```bash
git add core/src/domain/service.ts core/src/api/auth.ts core/src/api/app.ts core/src/api/logical-routes/personal.ts core/src/smoke.ts core/test/approval-helper.ts core/test/approval.test.ts $(git diff --name-only -- core/test)
git commit -m "feat(core): posts from people who are not approved wait instead of publishing"
```

---

### Task 3: Waiting people are invisible, and cannot add feeds or keys

**Files:**
- Modify: `core/src/logical/projector.ts` (`resolveLocalAccount`), `core/src/logical/store.ts` (its type and binding), `core/src/api/logical-routes/read.ts`, `core/src/api/logical-routes/personal.ts`, `core/src/api/app.ts`, `core/src/domain/push.ts` (`resolveLocalTopic`), `core/src/domain/source-service.ts`, `core/src/domain/source-repository.ts` (`SubscribeResult`), `core/src/storage/source-sqlite.ts` (`localFollowsFor`), `core/src/auth.ts`
- Test: `core/test/approval-visibility.test.ts`

**Interfaces:**
- Consumes: `personVisibleSql`, `repo.people.isVisible/isWaitingAuthUser`, `makeTestApp`.
- Produces: `service.getPublicUser(handle: string): Promise<User | undefined>`; `resolveLocalAccount(tx, handle, viewerId?: string | null)`; `SubscribeResult` and the `importOpml` result gain `{ kind: 'waiting' }`; constant `NOT_YET = { error: 'available once your account is approved' }` exported from `app.ts`.

- [ ] **Step 1: Write the failing test** — `core/test/approval-visibility.test.ts`

```ts
import { test, expect } from 'vitest'
import { makeTestApp, PUB } from './approval-helper.ts'
import { resolveLocalTopic } from '../src/domain/push.ts'

async function world() {
  const t = await makeTestApp()
  const spammer = await t.register('new@x.test')
  expect((await t.send('PATCH', '/me', spammer, { handle: 'cheap-pills', displayName: 'CHEAP PILLS' })).status).toBe(200)
  return { t, spammer }
}

test('a waiting person exists on no public surface', async () => {
  const { t, spammer } = await world()
  const reader = await t.admin()
  for (const path of ['/users/cheap-pills/stats', '/users/cheap-pills/follows', '/users/cheap-pills/following.opml',
    '/users/cheap-pills/feed.xml', '/users/cheap-pills/feed.json', '/timeline?author=cheap-pills', '/timeline?followed_by=cheap-pills', '/handles/cheap-pills']) {
    const res = await t.app.request(path)
    expect([path, res.status]).toEqual([path, 404])
    expect(await res.text()).not.toMatch(/pills/i)
  }
  // what they wrote: a post and a reply, nowhere, and nothing for the live streams to send
  const root = ((await (await t.send('POST', '/posts', reader, { content: 'root' })).json()) as { post: { id: string } }).post.id
  const seq = () => t.repo.raw.prepare('SELECT max(sequence) FROM logical_journal_v2').pluck().get()
  const before = seq()
  await t.send('POST', '/posts', spammer, { content: 'BUY PILLS' })
  await t.send('POST', '/posts', spammer, { content: 'BUY PILLS', inReplyTo: root })
  expect(seq()).toBe(before)
  for (const path of ['/timeline', `/post/${root}/thread`, `/post/${root}/comments.xml`, '/users/rss.xml']) {
    const res = await t.app.request(path)
    expect([path, res.status]).toEqual([path, 200])
    expect(await res.text()).not.toMatch(/pills/i)
  }
  expect((await t.send('POST', '/me/follows', reader, { handle: 'cheap-pills' })).status).toBe(404)
  expect(await resolveLocalTopic(t.repo, PUB, `${PUB}/users/cheap-pills/feed.xml`)).toBeNull()
  const sub = await t.send('POST', '/me/subscriptions', reader, { url: `${PUB}/users/cheap-pills/feed.xml`, commandId: 'c1' })
  expect(sub.status).toBe(409) // "unavailable", never fetched as a remote feed
  expect(t.repo.raw.prepare('SELECT count(*) FROM remote_sources_v2').pluck().get()).toBe(0)
})

test('someone followed while approval was off drops out of public follow lists, and can still be unfollowed', async () => {
  const { t, spammer } = await world()
  const reader = await t.admin()
  await t.send('PATCH', '/me', reader, { handle: 'boss' })
  await t.repo.setSetting('approval', 'off')
  expect((await t.send('POST', '/me/follows', reader, { handle: 'cheap-pills' })).status).toBe(200)
  await t.repo.setSetting('approval', 'on')
  expect(await (await t.app.request('/users/boss/follows')).text()).not.toMatch(/pills/i)
  expect((await t.send('DELETE', '/me/follows/cheap-pills', reader)).status).toBe(200)
  expect(t.repo.raw.prepare('SELECT count(*) FROM follows').pluck().get()).toBe(0)
  expect((await t.me(spammer)).isWaiting).toBe(true)
})

test('a waiting person finds themselves, so their home and following pages load', async () => {
  const { t, spammer } = await world()
  for (const path of ['/timeline?followed_by=cheap-pills', '/users/cheap-pills/follows', '/users/cheap-pills/stats']) {
    expect([path, (await t.send('GET', path, spammer)).status]).toEqual([path, 200])
  }
})

test('feeds, OPML and API keys open only with approval', async () => {
  const { t, spammer } = await world()
  const opml = '<opml version="2.0"><body><outline type="rss" xmlUrl="https://203.0.113.10/f.xml"/></body></opml>'
  const tries = async (n: string) => {
    const sub = await t.send('POST', '/me/subscriptions', spammer, { url: 'https://203.0.113.10/one.xml', commandId: `s${n}` })
    const imp = await t.app.request('/me/follows/opml', { method: 'POST', headers: { cookie: spammer, origin: 'http://web.test', 'x-rsc-command-id': `o${n}` }, body: opml })
    const key = await t.send('POST', '/me/api-keys', spammer, { name: 'k', permissions: { posts: ['write'] } })
    const rest = await t.send('POST', '/api/auth/api-key/create', spammer, { configId: 'user', name: 'k' })
    return [sub.status, imp.status, key.status, rest.status]
  }
  expect(await tries('1')).toEqual([403, 403, 403, 403])
  t.repo.people.stampApproved((await t.me(spammer)).user.id, new Date().toISOString())
  expect(await tries('2')).toEqual([201, 200, 201, 200])
})
```

- [ ] **Step 2: Run to see it fail** — `(cd core && npx vitest run test/approval-visibility.test.ts)`. Expected: FAIL, first path answers 200.

- [ ] **Step 3: Implement the lookups**

`projector.ts` (import `personVisibleSql`):

```ts
// Public lookup of a local person. Someone waiting for approval answers as unknown to
// everyone but themselves (viewerId): their home page opens on their own lens.
export function resolveLocalAccount(tx: ReadTx, handle: string, viewerId: string | null = null): PublicLocalAccount | undefined {
  const u = tx.prepare(
    `SELECT u.id, u.handle, u.display_name FROM users u WHERE u.handle = ? AND u.kind = 'local' AND (u.id = ? OR ${personVisibleSql('u')})`,
  ).get(handle.toLowerCase(), viewerId) as { id: string; handle: string; display_name: string } | undefined
  return u ? { id: u.id, handle: u.handle, displayName: u.display_name } : undefined
}
```

`store.ts`: interface `resolveLocalAccount(handle: string, viewerId?: string | null): PublicLocalAccount | undefined`, binding `(handle, viewerId) => resolveLocalAccount(tx, handle, viewerId)`. `read.ts`: `tx.resolveLocalAccount(spec.handle, viewer.localAccountId)`; `feedAccount` calls `service.getPublicUser(handle)`.

`service.ts`, next to `getUserByHandle`:

```ts
    // getUserByHandle for anything the public can reach. Admin routes and unfollow
    // keep the plain one.
    async getPublicUser(handle: string) {
      const user = await repo.getUserByHandle(handle)
      return user && repo.people.isVisible(user.id) ? user : undefined
    },
```

`app.ts`: below `resolveUser` add

```ts
  // A public lookup that still lets a waiting person find themselves.
  async function resolvePublicUser(c: Context, handleRaw: string): Promise<User | undefined> {
    const user = await resolveUser(handleRaw)
    if (!user || service.people.isVisible(user.id)) return user
    const session = await deps.auth.api.getSession({ headers: c.req.raw.headers })
    return session && user.authUserId === session.user.id ? user : undefined
  }
```

and use `resolvePublicUser(c, …)` in `/users/:handle/follows`, `/users/:handle/stats`, `/users/:handle/following.opml` and `POST /me/follows`. `DELETE /me/follows/:target` keeps `resolveUser`. In `personal.ts`, `POST /me/api-follows` uses `service.getPublicUser`; its `DELETE` stays.

`push.ts` `resolveLocalTopic`: `if (!user || user.kind !== 'local' || !repo.people.isVisible(user.id)) return null`.

`source-sqlite.ts` `localFollowsFor`: add `AND ${personVisibleSql('u')}` to the `WHERE`.

- [ ] **Step 4: Implement the gates**

`source-service.ts`: `SourceStore` becomes `Pick<Repository, 'getSetting' | 'getUserByHandle' | 'people'> & { sources: SourceRepository }`. First line of `subscribeByUrl` and of `importOpml`:

```ts
      if (!repo.people.isVisible(owner.id)) return { kind: 'waiting' }
```

In `subscribeByUrl`, inside `if (target && target.kind === 'local') {`, first line: `if (!repo.people.isVisible(target.id)) return { kind: 'unavailable' }`. In `importOpml` at the same place: `if (!repo.people.isVisible(target.id)) { unavailableCount++; continue }`. Add `| { kind: 'waiting' }` to `SubscribeResult` in `source-repository.ts` and to `importOpml`'s return type in the interface and the method.

`app.ts`: `export const NOT_YET = { error: 'available once your account is approved' }` beside `NEUTRAL_UNAVAILABLE`; both subscribe switches (`app.ts`, and `personal.ts`, importing it) gain `case 'waiting': return c.json(NOT_YET, 403)`; the OPML route becomes:

```ts
    if ('kind' in result) return result.kind === 'waiting' ? c.json(NOT_YET, 403) : c.json(IDEMPOTENCY_CONFLICT, 409)
```

`personal.ts` `POST /me/api-keys`, after the anonymous check: `if (users.people.isWaitingAuthUser(session.user.id)) return c.json(NOT_YET, 403)`. `auth.ts`: add `people: { isWaitingAuthUser(authUserId: string): boolean }` to `AuthDeps.users`, and in `reject-anon-api-key-create` after `if (!userId) return`:

```ts
              if (deps.users.people.isWaitingAuthUser(userId)) {
                throw new APIError('FORBIDDEN', { message: 'available once your account is approved' })
              }
```

- [ ] **Step 5: Run all, fix older tests as in Task 2 Step 4** (candidates: `auth-admin-key-gate`, `logical-feeds`, `api-key-cap`, `api-key-plugin`, `federation-following`, `source-capability-api`, `source-control-integration`, `subscriptions-api`; in `admin-settings` put the line inside the one test "enforced on the next subscribe", after its GET assertion, not in `makeApp`), then commit

Run: `(cd core && npx vitest run && npx tsc --noEmit)` — expected: all pass.

```bash
git add $(git diff --name-only -- core) core/test/approval-visibility.test.ts
git commit -m "feat(core): people waiting for approval are invisible and cannot add feeds or keys"
```

---

### Task 4: Reserved names, rename and follow limits

**Files:**
- Create: `core/src/domain/reserved-names.ts`
- Modify: `core/src/api/post-limit.ts`, `core/src/domain/service.ts` (`updateUserProfile`), `core/src/api/app.ts`, `core/src/api/logical-routes/personal.ts`, tests `api-key-cap`, `api-key-rate-limit`, `personal-api-routes`
- Test: `core/test/names-and-limits.test.ts`

**Interfaces:**
- Produces: `hasReservedWord(name: string): boolean`; `createWriteLimits(service): { posts; renames; follows }` (each a `MiddlewareHandler`), replacing `postLimit`; `PersonalApiDeps.limits` replacing `limitPosts`; `service.updateUserProfile(userId, patch, opts?: { isAdmin?: boolean })`.

- [ ] **Step 1: Write the failing test** — `core/test/names-and-limits.test.ts`

```ts
import { test, expect } from 'vitest'
import { hasReservedWord } from '../src/domain/reserved-names.ts'
import { makeTestApp } from './approval-helper.ts'

test('reserved words count only as whole words', () => {
  for (const s of ['admin', 'Site Admin', 'rsc-support', 'ＡＤＭＩＮ', 'Official.News']) expect([s, hasReservedWord(s)]).toEqual([s, true])
  for (const s of ['administer', 'modern', 'helpful-hana', 'Rooty', 'paul']) expect([s, hasReservedWord(s)]).toEqual([s, false])
})

test('only an admin can take a reserved name; a holder can still change the other field', async () => {
  const t = await makeTestApp()
  const user = await t.register('u@x.test')
  expect((await t.send('PATCH', '/me', user, { handle: 'admin' })).status).toBe(400)
  expect((await t.send('PATCH', '/me', user, { displayName: 'Site Admin' })).status).toBe(400)
  const boss = await t.admin()
  expect((await t.send('PATCH', '/me', boss, { handle: 'admin', displayName: 'Admin' })).status).toBe(200)
  // someone who already holds one: the settings form always submits both fields
  const id = (await t.me(user)).user.id
  t.repo.raw.prepare(`UPDATE users SET handle = 'help-desk' WHERE id = ?`).run(id)
  expect((await t.send('PATCH', '/me', user, { handle: 'help-desk', displayName: 'Hana' })).status).toBe(200)
})

test('5 renames an hour per person; all guests share 60 follows', async () => {
  const t = await makeTestApp()
  const user = await t.register('u@x.test')
  const s: number[] = []
  for (let i = 0; i < 6; i++) s.push((await t.send('PATCH', '/me', user, { displayName: `n${i}` })).status)
  expect(s).toEqual([200, 200, 200, 200, 200, 429])
  const boss = await t.admin()
  await t.send('PATCH', '/me', boss, { handle: 'boss' })
  let ok = 0
  for (let g = 0; g < 4; g++) {
    const guest = await t.guest()
    for (let i = 0; i < 20; i++) if ((await t.send('POST', '/me/follows', guest, { handle: 'boss' })).status === 200) ok++
  }
  expect(ok).toBe(60)
  expect((await t.send('POST', '/me/follows', user, { handle: 'boss' })).status).toBe(200)
})
```

- [ ] **Step 2: Run to see it fail** — expected: cannot find `reserved-names.ts`.

- [ ] **Step 3: Implement**

`core/src/domain/reserved-names.ts`:

```ts
const RESERVED = new Set(['admin', 'administrator', 'mod', 'moderator', 'support', 'help', 'root', 'system', 'staff', 'official', 'security'])

// ponytail: whole words after NFKC only. Look-alike letters (Cyrillic а) and "adm1n"
// pass; review shows a newcomer's name before approval, later renames are a known gap.
export function hasReservedWord(name: string): boolean {
  return name.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => RESERVED.has(w))
}
```

`core/src/api/post-limit.ts` — keep the window constants for posts, replace the function:

```ts
interface WriteLimit { windowMs: number; perGuest: number; allGuests: number; perAccount: number; error: string }

// Slots are taken before the write, not counted after it, so parallel requests cannot
// all pass the check first. A refused write gives its slots back.
function writeLimit(l: WriteLimit): MiddlewareHandler {
  const perGuest = fixedWindow(l.windowMs, l.perGuest)
  const allGuests = fixedWindow(l.windowMs, l.allGuests)
  const perAccount = fixedWindow(l.windowMs, l.perAccount)
  return async (c, next) => {
    const id = c.get('coreUser').id
    // Unset on key-authed routes: only registered users can hold a key.
    const guest = c.get('sessionIsAnonymous') === true
    const taken: [FixedWindow, string][] = []
    const release = () => { for (const [w, key] of taken) w.release(key) }
    for (const [w, key] of (guest ? [[perGuest, id], [allGuests, '']] : [[perAccount, id]]) as [FixedWindow, string][]) {
      if (!w.take(key)) {
        release()
        return c.json({ error: l.error }, 429)
      }
      taken.push([w, key])
    }
    await next()
    if (!c.res.ok) release()
  }
}

const HOUR_MS = 60 * 60_000

// ONE set per app, mounted on the cookie routes AND the key routes, so they share a
// budget. Follows and renames each make every open page reload its timeline.
export function createWriteLimits(service: Pick<Service, 'getSetting'>) {
  const posts = writeLimit({ windowMs: WINDOW_MS, perGuest: PER_GUEST, allGuests: ALL_GUESTS, perAccount: PER_ACCOUNT, error: 'too many posts; try again in a few minutes' })
  return {
    posts: (async (c, next) => {
      if (c.get('sessionIsAnonymous') === true && (await service.getSetting('guest_posting')) === 'off') {
        return c.json({ error: 'guest posting is off on this site; log in to post' }, 403)
      }
      return posts(c, next)
    }) as MiddlewareHandler,
    renames: writeLimit({ windowMs: HOUR_MS, perGuest: 5, allGuests: 60, perAccount: 5, error: 'too many name changes; try again in an hour' }),
    follows: writeLimit({ windowMs: HOUR_MS, perGuest: 60, allGuests: 60, perAccount: 60, error: 'too many follows; try again in an hour' }),
  }
}
export type WriteLimits = ReturnType<typeof createWriteLimits>
```

`app.ts`: `const limits = createWriteLimits(service)`; `limitPosts` → `limits.posts`; pass `limits` to `mountPersonalApiRoutes`; add `limits.renames` after `authed` on `PATCH /me`, and `limits.follows` after the auth middlewares on `POST /me/follows`, `POST /me/subscriptions`, `POST /me/follows/opml`. `personal.ts`: `PersonalApiDeps.limits: WriteLimits`; `limits.posts` on the two post routes, `limits.renames` on `PATCH /me/api-profile`, `limits.follows` on `POST /me/api-follows` and `POST /me/api-subscriptions`. In the three tests that mount these routes, `limitPosts: postLimit(service)` → `limits: createWriteLimits(service)`.

`service.updateUserProfile` becomes `async` (every caller already awaits it), gains `opts: { isAdmin?: boolean } = {}` and, before the final `return`:

```ts
      if (!opts.isAdmin) {
        const cur = await repo.getUser(userId)
        for (const field of ['handle', 'displayName'] as const) {
          const v = normalized[field]
          // Only a value that changes: the settings form always sends both.
          if (v !== undefined && v !== cur?.[field] && hasReservedWord(v)) throw new DomainError('that name is reserved')
        }
      }
```

`PATCH /me` passes `{ isAdmin: c.get('isAdmin') }` as third argument. The key route passes nothing.

- [ ] **Step 4: Run all and commit**

Run: `(cd core && npx vitest run && npx tsc --noEmit)` — expected: all pass. A test that renames someone to a reserved word uses another word instead.

```bash
git add core/src/domain/reserved-names.ts core/test/names-and-limits.test.ts $(git diff --name-only -- core)
git commit -m "feat(core): reserve staff names, limit renames and follows"
```

---

### Task 5: Review: approve, delete, clear guests

**Files:**
- Create: `core/src/api/review-routes.ts`
- Modify: `core/src/storage/people-sqlite.ts`, `core/src/domain/service.ts`, `core/src/api/app.ts`
- Test: `core/test/review.test.ts`

**Interfaces:**
- Produces: `people.listReview(input: { cursor?: Cursor; limit: number; registeredOnly: boolean }): Page<ReviewEntry>`, `people.countReview(): number`, `people.approve(input: ApproveInput): ApproveResult`, `people.waitingGuests(): { id: string; authUserId: string }[]`; `service.approvePerson(input: Omit<ApproveInput, 'now' | 'publicUrl'>): Promise<ApproveResult>`, `service.deletePerson(userId: string): Promise<{ ok: true } | { error: 'unknown' | 'remote' }>`, `service.deleteWaitingGuests(): number`; `mountReviewRoutes(app, { service, adminEmails })`.
- Routes: `GET /admin/review?cursor&limit&who=registered` → `{ items, nextCursor, total }`; `POST /admin/review/:id/approve` body `{ handle, displayName, postIds }`; `DELETE /admin/review/guests` → `{ deleted }`; `DELETE /admin/people/:id`.

```ts
export interface ReviewEntry { id: string; handle: string; displayName: string; email: string | null; isGuest: boolean; createdAt: string; posts: HeldPost[] }
export interface ApproveInput { userId: string; handle: string; displayName: string; postIds: string[]; now: string; publicUrl: string | null }
export type ApproveResult = { kind: 'approved'; published: number; dropped: number } | { kind: 'changed' } | { kind: 'unknown' }
```

- [ ] **Step 1: Write the failing test** — `core/test/review.test.ts`

```ts
import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'
import type { ReviewEntry } from '../src/storage/people-sqlite.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const list = async (t: T, admin: string, q = '') =>
  (await (await t.send('GET', `/admin/review${q}`, admin)).json()) as { items: ReviewEntry[]; total: number }
const approve = (t: T, admin: string, e: ReviewEntry) =>
  t.send('POST', `/admin/review/${e.id}/approve`, admin, { handle: e.handle, displayName: e.displayName, postIds: e.posts.map((p) => p.id) })
const river = async (t: T) => ((await (await t.app.request('/timeline')).json()) as { timeline: { content: string }[] }).timeline.map((i) => i.content)

test('the list: guests with a post, registered people with or without; never a silent guest or an approved person', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  await t.me(await t.guest())
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'guest post' })
  await t.me(await t.register('silent@x.test'))
  const all = await list(t, admin)
  expect(all.total).toBe(2)
  expect(all.items.map((e) => [e.isGuest, e.email, e.posts.length])).toEqual([[true, null, 1], [false, 'silent@x.test', 0]])
  expect((await list(t, admin, '?who=registered')).items.map((e) => e.email)).toEqual(['silent@x.test'])
  expect((await t.send('GET', '/admin/review', g)).status).toBe(403)
})

test('approve publishes in order, once, pings peers once, and later posts are direct', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test')
  for (const c of ['one', 'two', 'three', 'four', 'five']) await t.send('POST', '/posts', u, { content: c })
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  const [e] = (await list(t, admin)).items
  const res = await approve(t, admin, e)
  expect(await res.json()).toEqual({ published: 5, dropped: 0 })
  expect(await river(t)).toEqual(['five', 'four', 'three', 'two', 'one'])
  expect(pings).toBe(1)
  expect((await list(t, admin)).total).toBe(0)
  expect((await t.send('POST', '/posts', u, { content: 'six' })).status).toBe(201)
  expect(await (await t.app.request('/users/rss.xml')).text()).toContain('five')
})

test('approve covers only what was shown: a later post or rename is refused, a deleted post is not', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test')
  await t.send('POST', '/posts', u, { content: 'nice' })
  const [seen] = (await list(t, admin)).items
  await t.send('POST', '/posts', u, { content: 'BUY PILLS' })
  expect((await approve(t, admin, seen)).status).toBe(409)
  expect(await river(t)).toEqual([])
  const [both] = (await list(t, admin)).items
  await t.send('PATCH', '/me', u, { displayName: 'CHEAP PILLS' })
  expect((await approve(t, admin, both)).status).toBe(409)
  const [now] = (await list(t, admin)).items
  await t.send('DELETE', `/me/held-posts/${now.posts[1].id}`, u)
  expect(await (await approve(t, admin, now)).json()).toEqual({ published: 1, dropped: 0 })
})

test('a reply whose target was deleted meanwhile is dropped and counted; a live one threads', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const post = async (content: string) => ((await (await t.send('POST', '/posts', admin, { content })).json()) as { post: { id: string } }).post.id
  const [gone, live] = [await post('gone'), await post('live')]
  const u = await t.register('u@x.test')
  for (const inReplyTo of [gone, live]) await t.send('POST', '/posts', u, { content: `re ${inReplyTo}`, inReplyTo })
  await t.send('DELETE', `/posts/${gone}`, admin)
  const [e] = (await list(t, admin)).items
  expect(await (await approve(t, admin, e)).json()).toEqual({ published: 1, dropped: 1 })
  expect(await (await t.app.request(`/post/${live}/thread`)).text()).toContain(`re ${live}`)
})

test('approval survives registration; a guest left behind by a login is neither listed nor approvable', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'hello' })
  const [e] = (await list(t, admin)).items
  const authId = t.repo.raw.prepare('SELECT auth_user_id FROM users WHERE id = ?').pluck().get(e.id) as string
  t.repo.deleteAuthRows(authId)
  expect((await list(t, admin)).total).toBe(0)
  expect((await approve(t, admin, e)).status).toBe(404)
  const g2 = await t.guest(); await t.send('POST', '/posts', g2, { content: 'hello' })
  const [e2] = (await list(t, admin)).items
  await approve(t, admin, e2)
  await t.repo.setAuthUserId(e2.id, 'registered-later') // what onLinkAccount does
  expect(t.repo.people.isVisible(e2.id)).toBe(true)
})

test('delete removes person and posts; clearing guests spares registered and approved people', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  const u = await t.register('u@x.test'); await t.send('POST', '/posts', u, { content: 'reg' })
  for (let i = 0; i < 3; i++) await t.send('POST', '/posts', await t.guest(), { content: `g${i}` })
  const [, , , approved] = (await list(t, admin)).items
  await approve(t, admin, approved)
  expect(await (await t.send('DELETE', '/admin/review/guests', admin)).json()).toEqual({ deleted: 2 })
  const left = (await list(t, admin)).items
  expect(left.map((e) => e.email)).toEqual(['u@x.test'])
  expect(await river(t)).toEqual(['g2'])
  expect((await t.send('DELETE', `/admin/people/${left[0].id}`, admin)).status).toBe(200)
  expect((await t.send('GET', '/me', u)).status).toBe(401) // its login is gone too
  expect((await list(t, admin)).total).toBe(0)
})
```

Add two more tests to this file:

```ts
test('a guest who registers before approval is approved as a registered person, and then federates', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'from a guest' })
  await t.send('POST', '/api/auth/sign-up/email', g, { email: 'g@x.test', password: 'password123', name: 'g' })
  t.repo.raw.prepare(`UPDATE user SET emailVerified = 1 WHERE email = 'g@x.test'`).run()
  expect((await t.send('POST', '/api/auth/sign-in/email', g, { email: 'g@x.test', password: 'password123' })).status).toBe(200)
  const [e] = (await list(t, admin)).items
  expect([e.isGuest, e.email, e.posts.length]).toEqual([false, 'g@x.test', 1])
  await approve(t, admin, e)
  expect(await (await t.app.request('/users/rss.xml')).text()).toContain('from a guest')
})
```

and one for a reply to a HIDDEN post: seed a visible remote item the way `logical-reply-target.test.ts` does, hold two replies to it from two people, approve one (published 1, dropped 0), run `UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`, approve the other (published 0, dropped 1).

- [ ] **Step 2: Run to see it fail** — expected: `/admin/review` answers 404.

- [ ] **Step 3: Implement storage** — in `people-sqlite.ts` add the three types above, these imports, and the methods:

```ts
import type { Cursor } from '../domain/source-repository.ts'
import { clampLimit, splitPage } from '../domain/source-repository.ts'
import type { Page, User } from '../domain/types.ts'
import { createLocalPost } from '../logical/local.ts'
import { itemOrdinaryVisible } from '../logical/projector.ts'

// Who belongs on the review page (spec §4). The inner join drops a guest left behind
// by a login: with no auth row its posts would no longer count as a guest's.
const REVIEW_FROM = `FROM users u JOIN user au ON au.id = u.auth_user_id
  WHERE u.kind = 'local' AND (EXISTS (SELECT 1 FROM held_posts h WHERE h.author_id = u.id)
    OR (au.isAnonymous IS NOT 1 AND NOT ${personVisibleSql('u')}))`
```
```ts
  countReview(): number {
    return this.raw.prepare(`SELECT count(*) ${REVIEW_FROM}`).pluck().get() as number
  }

  listReview(input: { cursor?: Cursor; limit: number; registeredOnly: boolean }): Page<ReviewEntry> {
    const lim = clampLimit(input.limit)
    const after = input.cursor
    const rows = this.raw.prepare(
      `SELECT u.id AS id, u.handle AS handle, u.display_name AS displayName, u.created_at AS created_at, au.email AS email, au.isAnonymous AS anon
       ${REVIEW_FROM} ${input.registeredOnly ? 'AND au.isAnonymous IS NOT 1' : ''}
       ${after ? 'AND (u.created_at > ? OR (u.created_at = ? AND u.id > ?))' : ''}
       ORDER BY u.created_at, u.id LIMIT ?`,
    ).all(...(after ? [after.createdAt, after.createdAt, after.id] : []), lim + 1) as { id: string; handle: string; displayName: string; created_at: string; email: string; anon: number | null }[]
    const { page, nextCursor } = splitPage(rows, lim)
    return {
      items: page.map((r) => ({
        id: r.id, handle: r.handle, displayName: r.displayName, createdAt: r.created_at,
        isGuest: r.anon === 1, email: r.anon === 1 ? null : r.email, posts: this.listHeld(r.id),
      })),
      nextCursor,
    }
  }

  // Approves what the admin SAW: a post or a name that arrived after the page was
  // rendered refuses the whole thing. A post deleted meanwhile does not.
  approve(input: ApproveInput): ApproveResult {
    return this.write(() => {
      const u = this.raw.prepare(
        `SELECT u.id, u.handle, u.display_name AS displayName, u.created_at AS createdAt, u.auth_user_id AS authUserId
         FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND u.kind = 'local'`,
      ).get(input.userId) as Pick<User, 'id' | 'handle' | 'displayName' | 'createdAt' | 'authUserId'> | undefined
      if (!u) return { kind: 'unknown' }
      const held = this.listHeld(u.id)
      if (u.handle !== input.handle || u.displayName !== input.displayName || held.some((h) => !input.postIds.includes(h.id))) return { kind: 'changed' }
      this.stampApproved(u.id, input.now)
      const author: User = { ...u, kind: 'local', feedUrl: null }
      const base = Date.parse(input.now)
      let published = 0, dropped = 0
      for (const h of held) {
        if (h.inReplyToId && !itemOrdinaryVisible(this.raw, h.inReplyToId)) { dropped++; continue }
        // One millisecond apart: equal times would sort by random id.
        createLocalPost({ tx: this.raw, author, content: h.content, replyToId: h.inReplyToId, now: new Date(base + published).toISOString(), publicUrl: input.publicUrl })
        published++
      }
      this.raw.prepare(`DELETE FROM held_posts WHERE author_id = ?`).run(u.id)
      return { kind: 'approved', published, dropped }
    })
  }

  waitingGuests(): { id: string; authUserId: string }[] {
    return this.raw.prepare(
      `SELECT u.id AS id, au.id AS authUserId FROM users u JOIN user au ON au.id = u.auth_user_id
       WHERE au.isAnonymous = 1 AND u.approved_at IS NULL AND EXISTS (SELECT 1 FROM held_posts h WHERE h.author_id = u.id)`,
    ).all() as { id: string; authUserId: string }[]
  }
```

- [ ] **Step 4: Implement service and routes**

`service.ts` — above `const service = {`:

```ts
  // The one way a local account goes away: core rows and login in one transaction, so
  // a crash cannot leave a working login behind.
  function destroyAccount(user: { id: string; authUserId: string | null }): void {
    repo.people.write(() => {
      logical.deleteLocalAccount({ accountId: user.id, actorId: user.id, now: new Date().toISOString() })
      if (user.authUserId) repo.deleteAuthRows(user.authUserId)
    })
  }
```

`deleteLocalAccount(handle)` keeps its two checks, then calls `destroyAccount(user)` and emits as before. New members:

```ts
    async deletePerson(userId: string): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUser(userId)
      return user ? service.deleteLocalAccount(user.handle) : { error: 'unknown' }
    },
    async approvePerson(input: Omit<ApproveInput, 'now' | 'publicUrl'>): Promise<ApproveResult> {
      const result = repo.people.approve({ ...input, now: new Date().toISOString(), publicUrl })
      if (result.kind === 'approved' && result.published > 0) bus.emitNewPost({ authorId: input.userId, handle: input.handle })
      return result
    },
    // Nothing of theirs is public, so peers need no notice.
    deleteWaitingGuests(): number {
      return repo.people.write(() => {
        const guests = repo.people.waitingGuests()
        for (const g of guests) destroyAccount(g)
        return guests.length
      })
    },
```

`core/src/api/review-routes.ts`:

```ts
import type { Hono } from 'hono'
import type { Service } from '../domain/service.ts'
import { jsonWrite, pageArgs } from './app.ts'

// Mounted after app.use('/admin/*', authed, requireAdmin()), which gates every route here.
export function mountReviewRoutes(app: Hono, deps: { service: Service; adminEmails: ReadonlySet<string> }): void {
  const { service } = deps

  app.get('/admin/review', (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json({ ...service.people.listReview({ ...args, registeredOnly: c.req.query('who') === 'registered' }), total: service.people.countReview() })
  })

  app.post('/admin/review/:id/approve', jsonWrite, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { handle?: unknown; displayName?: unknown; postIds?: unknown } | null
    if (!body || typeof body.handle !== 'string' || typeof body.displayName !== 'string'
      || !Array.isArray(body.postIds) || !body.postIds.every((p) => typeof p === 'string')) return c.json({ error: 'body invalid' }, 400)
    const r = await service.approvePerson({ userId: c.req.param('id') ?? '', handle: body.handle, displayName: body.displayName, postIds: body.postIds })
    if (r.kind === 'unknown') return c.json({ error: 'unknown person' }, 404)
    if (r.kind === 'changed') return c.json({ error: 'This person changed their name or posted again. Look again before approving.' }, 409)
    return c.json({ published: r.published, dropped: r.dropped })
  })

  app.delete('/admin/review/guests', (c) => c.json({ deleted: service.deleteWaitingGuests() }))

  app.delete('/admin/people/:id', async (c) => {
    const r = await service.deletePerson(c.req.param('id') ?? '')
    if ('error' in r) return c.json({ error: r.error === 'unknown' ? 'unknown person' : 'not a local account' }, r.error === 'unknown' ? 404 : 409)
    return c.json({ ok: true })
  })
}
```

`app.ts`: after the `app.use('/admin/*', …)` line, `mountReviewRoutes(app, { service, adminEmails })`.

- [ ] **Step 5: Run all and commit**

Run: `(cd core && npx vitest run && npx tsc --noEmit)` — expected: all pass.

```bash
git add core/src/api/review-routes.ts core/test/review.test.ts $(git diff --name-only -- core)
git commit -m "feat(core): review waiting people: approve what was seen, delete, clear guests"
```

---

### Task 6: Bans

**Files:**
- Create: `core/src/domain/bans.ts`
- Modify: `core/src/storage/people-sqlite.ts`, `core/src/domain/service.ts`, `core/src/api/review-routes.ts`, `core/src/auth.ts`, `core/src/storage/sqlite.ts` and `core/src/domain/repository.ts` (`listUsers`)
- Test: `core/test/bans.test.ts`

**Interfaces:**
- Produces: `type BanKind = 'email' | 'domain'`; `normalizeEmail(email: string): string`; `normalizeDomain(d: string): string | null`; `bannableDomain(email: string): string | null` (null for large providers); `banMatches(kind: BanKind, value: string, email: string): boolean`; `people.isBanned(email)`, `people.listBans()`, `people.addBan(kind, value, now)`, `people.liftBan(kind, value): boolean`, `people.accountsMatching(kind, value): { authUserId: string; userId: string | null; label: string; verified: boolean }[]`; `service.addBan(kind, value): { removedSignUps: number; stillActive: string[] }`, `service.banPerson(userId, wholeDomain)`.
- Routes: `GET /admin/bans` → `{ bans: { kind, value, createdAt }[] }`; `POST /admin/bans` and `DELETE /admin/bans`, body `{ kind, value }`; `POST /admin/people/:id/ban`, body `{ domain?: boolean }` → `{ removedSignUps, stillActive }`.
- `ReviewEntry` and `listUsers` rows gain `banDomain: string | null`; `listUsers` rows also gain `id: string`, `isGuest: boolean`, `isWaiting: boolean`, and now include guests.

- [ ] **Step 1: Write the failing test** — `core/test/bans.test.ts`

```ts
import { test, expect } from 'vitest'
import { banMatches, bannableDomain, normalizeEmail } from '../src/domain/bans.ts'
import { makeTestApp } from './approval-helper.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const signUp = (t: T, email: string) => t.send('POST', '/api/auth/sign-up/email', '', { email, password: 'password123', name: 'n' })
const verify = (t: T, email: string) => t.repo.raw.prepare('UPDATE user SET emailVerified = 1 WHERE email = ?').run(email)

test('variants of one address match; other people do not', () => {
  expect(normalizeEmail('A.B+spam@GoogleMail.com')).toBe('ab@gmail.com')
  expect(normalizeEmail('A.B+spam@Corp.test')).toBe('a.b@corp.test')
  expect(banMatches('email', 'ab@gmail.com', 'a.b+9@gmail.com')).toBe(true)
  expect(banMatches('email', 'a@x.test', 'ab@x.test')).toBe(false)
  expect(banMatches('domain', 'x.test', 'a@mail.x.test')).toBe(true)
  expect(banMatches('domain', 'x.test', 'a@notx.test')).toBe(false)
  expect(bannableDomain('a@spam.test')).toBe('spam.test')
  for (const d of ['gmail.com', 'hotmail.fr', 'yahoo.co.uk', 'pm.me']) expect([d, bannableDomain(`a@${d}`)]).toEqual([d, null])
})

test('delete and ban: account and login go, the address and its variants cannot return by any route', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const cookie = await t.register('spam@x.test')
  const id = (await t.me(cookie)).user.id
  await signUp(t, 'spam+2@x.test') // never verified: goes with the ban
  await signUp(t, 'spam+3@x.test'); verify(t, 'spam+3@x.test')
  await t.me(await t.register('innocent@x.test'))
  // a login link mailed before the ban
  await t.send('POST', '/api/auth/sign-in/magic-link', '', { email: 'spam+4@x.test' })
  const early = new URL(/https?:\/\/\S+/.exec(t.sent.at(-1)!.text)![0])

  const res = await t.send('POST', `/admin/people/${id}/ban`, admin, {})
  expect(await res.json()).toEqual({ removedSignUps: 1, stillActive: ['spam+3@x.test'] })
  expect((await t.send('GET', '/me', cookie)).status).toBe(401)

  const again = await signUp(t, 'SPAM+5@x.test')
  expect(again.status).toBe(403)
  expect(((await again.json()) as { message: string }).message).toBe("Registration isn't available for this address.")
  t.sent.length = 0
  expect((await t.send('POST', '/api/auth/sign-in/magic-link', '', { email: 'spam+6@x.test' })).status).toBe(200)
  expect(t.sent).toEqual([])
  await t.app.request(early.pathname + early.search, { headers: { 'x-forwarded-for': '10.9.9.9' } })
  expect(t.repo.raw.prepare(`SELECT email FROM user WHERE email LIKE 'spam%'`).pluck().all()).toEqual(['spam+3@x.test'])
  expect((await signUp(t, 'fine@x.test')).status).toBe(200)

  expect((await t.send('DELETE', '/admin/bans', admin, { kind: 'email', value: 'spam@x.test' })).status).toBe(200)
  expect((await signUp(t, 'spam@x.test')).status).toBe(200)
})

test('a domain ban covers subdomains, spares verified accounts, and never touches guests', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const keep = await t.register('keep@bad.test'); await t.me(keep)
  const g = await t.guest(); await t.me(g)
  expect((await t.send('POST', '/admin/bans', admin, { kind: 'domain', value: 'Bad.test' })).status).toBe(200)
  expect((await signUp(t, 'a@mail.bad.test')).status).toBe(403)
  expect((await t.send('GET', '/me', keep)).status).toBe(200)
  expect((await t.send('GET', '/me', g)).status).toBe(200)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toMatchObject({ bans: [{ kind: 'domain', value: 'bad.test' }] })
  for (const value of ['', 'no spaces.test', 'localhost']) expect((await t.send('POST', '/admin/bans', admin, { kind: 'domain', value })).status).toBe(400)
})

test('an admin cannot be banned; a guest is only deleted', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const me = (await t.me(admin)).user.id
  expect((await t.send('POST', `/admin/people/${me}/ban`, admin, {})).status).toBe(409)
  expect((await t.send('POST', '/admin/bans', admin, { kind: 'email', value: 'boss+x@x.test' })).status).toBe(409)
  const g = await t.guest(); const gid = (await t.me(g)).user.id
  expect((await t.send('POST', `/admin/people/${gid}/ban`, admin, { domain: true })).status).toBe(200)
  expect((await t.send('GET', '/me', g)).status).toBe(401)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toEqual({ bans: [] })
})

test('the users list shows guests, who is waiting, and which domain could be banned', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  await t.me(await t.register('u@spam.test')); await t.me(await t.guest())
  const { items } = (await (await t.send('GET', '/admin/users', admin)).json()) as { items: { isGuest: boolean; isWaiting: boolean; banDomain: string | null }[] }
  expect(items.map((u) => [u.isGuest, u.isWaiting, u.banDomain])).toEqual([[true, true, null], [false, true, 'spam.test'], [false, false, 'x.test']])
})
```

- [ ] **Step 2: Run to see it fail** — expected: cannot find `bans.ts`.

- [ ] **Step 3: Implement**

`core/src/domain/bans.ts`:

```ts
export type BanKind = 'email' | 'domain'

const GMAIL = new Set(['gmail.com', 'googlemail.com'])
// Banning one of these would close registration to a large part of everyone, so the
// one-click checkbox is not offered. The Bans page still allows it.
const LARGE_PROVIDER = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|pm)\.[a-z]{2,3}(?:\.[a-z]{2})?$/

function split(email: string): [string, string] {
  const at = email.lastIndexOf('@')
  return [email.slice(0, at), email.slice(at + 1)]
}

// One mailbox, one spelling: lower case, no +tag, and for Gmail no dots.
export function normalizeEmail(email: string): string {
  const [local, domain] = split(email.trim().toLowerCase())
  const base = local.split('+')[0]
  return GMAIL.has(domain) ? `${base.replaceAll('.', '')}@gmail.com` : `${base}@${domain}`
}

export function normalizeDomain(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^@/, '')
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(d) ? d : null
}

export function bannableDomain(email: string): string | null {
  const domain = split(email.toLowerCase())[1]
  return LARGE_PROVIDER.test(domain) ? null : domain
}

export function banMatches(kind: BanKind, value: string, email: string): boolean {
  if (kind === 'email') return normalizeEmail(email) === value
  const domain = split(email.trim().toLowerCase())[1]
  return domain === value || domain.endsWith(`.${value}`)
}
```

`people-sqlite.ts` (import from `../domain/bans.ts`):

```ts
  listBans(): { kind: BanKind; value: string; createdAt: string }[] {
    return this.raw.prepare(`SELECT kind, value, created_at AS createdAt FROM bans ORDER BY created_at DESC, value`).all() as { kind: BanKind; value: string; createdAt: string }[]
  }

  // ponytail: scans the list; an index on the address and each parent domain if an
  // instance ever keeps thousands of bans.
  isBanned(email: string): boolean {
    return this.listBans().some((b) => banMatches(b.kind, b.value, email))
  }

  addBan(kind: BanKind, value: string, now: string): void {
    this.raw.prepare(`INSERT INTO bans (kind, value, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(kind, value, now)
  }

  liftBan(kind: BanKind, value: string): boolean {
    return this.raw.prepare(`DELETE FROM bans WHERE kind = ? AND value = ?`).run(kind, value).changes > 0
  }

  // null for a guest, who has only a placeholder address.
  emailOfPerson(userId: string): string | null {
    return (this.raw.prepare(`SELECT au.email FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND au.isAnonymous IS NOT 1`).pluck().get(userId) as string | undefined) ?? null
  }

  accountsMatching(kind: BanKind, value: string): { authUserId: string; userId: string | null; label: string; verified: boolean }[] {
    const rows = this.raw.prepare(
      `SELECT au.id AS authUserId, au.email AS email, au.emailVerified AS verified, u.id AS userId, u.handle AS handle
       FROM user au LEFT JOIN users u ON u.auth_user_id = au.id WHERE au.isAnonymous IS NOT 1`,
    ).all() as { authUserId: string; email: string; verified: number; userId: string | null; handle: string | null }[]
    return rows.filter((r) => banMatches(kind, value, r.email))
      .map((r) => ({ authUserId: r.authUserId, userId: r.userId, label: r.handle ? `@${r.handle}` : r.email, verified: r.verified === 1 }))
  }
```

(`label` is the handle, or the address of an account that never opened the site.)

`service.ts`:

```ts
    // Sign-ups that never verified go with the ban; a verified account is a person who
    // may be innocent (a whole-domain ban), so it is reported instead.
    addBan(kind: BanKind, value: string): { removedSignUps: number; stillActive: string[] } {
      return repo.people.write(() => {
        repo.people.addBan(kind, value, new Date().toISOString())
        const matches = repo.people.accountsMatching(kind, value)
        const unverified = matches.filter((m) => !m.verified)
        for (const m of unverified) {
          if (m.userId) destroyAccount({ id: m.userId, authUserId: m.authUserId })
          else repo.deleteAuthRows(m.authUserId)
        }
        return { removedSignUps: unverified.length, stillActive: matches.filter((m) => m.verified).map((m) => m.label) }
      })
    },
    async banPerson(userId: string, wholeDomain: boolean): Promise<{ removedSignUps: number; stillActive: string[] } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUser(userId)
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'local') return { error: 'remote' }
      const email = repo.people.emailOfPerson(userId) // null for a guest: only delete
      const domain = email && wholeDomain ? bannableDomain(email) : null
      const result = repo.people.write(() => {
        destroyAccount(user)
        const r = email ? service.addBan('email', normalizeEmail(email)) : { removedSignUps: 0, stillActive: [] }
        if (!domain) return r
        const d = service.addBan('domain', domain)
        return { removedSignUps: r.removedSignUps + d.removedSignUps, stillActive: [...new Set([...r.stillActive, ...d.stillActive])] }
      })
      bus.emitNewPost({ authorId: user.id, handle: user.handle }) // peers drop the account's posts too
      return result
    },
```

`review-routes.ts`:

```ts
  const isAdminAddress = (email: string) => [...deps.adminEmails].some((a) => normalizeEmail(a) === normalizeEmail(email))

  app.post('/admin/people/:id/ban', jsonWrite, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { domain?: unknown } | null
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const id = c.req.param('id') ?? ''
    const email = service.people.emailOfPerson(id)
    if (email && isAdminAddress(email)) return c.json({ error: 'an admin cannot be banned' }, 409)
    const r = await service.banPerson(id, body.domain === true)
    if ('error' in r) return c.json({ error: r.error === 'unknown' ? 'unknown person' : 'not a local account' }, r.error === 'unknown' ? 404 : 409)
    return c.json(r)
  })

  // One parser for add and lift, so a ban can be lifted however it is typed.
  async function readBan(c: Context): Promise<{ kind: BanKind; value: string } | null> {
    const b = (await c.req.json().catch(() => null)) as { kind?: unknown; value?: unknown } | null
    if (!b || typeof b.value !== 'string' || b.value.length > 320) return null
    if (b.kind === 'domain') { const value = normalizeDomain(b.value); return value ? { kind: 'domain', value } : null }
    return b.kind === 'email' && /^[^\s@]+@[^\s@]+$/.test(b.value.trim()) ? { kind: 'email', value: normalizeEmail(b.value) } : null
  }

  app.get('/admin/bans', (c) => c.json({ bans: service.people.listBans() }))
  app.post('/admin/bans', jsonWrite, async (c) => {
    const ban = await readBan(c)
    if (!ban) return c.json({ error: 'enter an email address or a domain' }, 400)
    if (ban.kind === 'email' && isAdminAddress(ban.value)) return c.json({ error: 'an admin cannot be banned' }, 409)
    return c.json(service.addBan(ban.kind, ban.value))
  })
  app.delete('/admin/bans', jsonWrite, async (c) => {
    const ban = await readBan(c)
    if (!ban) return c.json({ error: 'enter an email address or a domain' }, 400)
    return service.people.liftBan(ban.kind, ban.value) ? c.json({ ok: true }) : c.json({ error: 'unknown ban' }, 404)
  })
```

`auth.ts` — `AuthDeps.users.people` gains `isBanned(email: string): boolean`. Three places, beside `registrationClosed()`:

```ts
        // sendMagicLink: replaces the closed-registration condition
        if ((registrationClosed() || deps.users.people.isBanned(email)) && !deps.sqlite.prepare(`SELECT 1 FROM user WHERE email = ?`).get(email.toLowerCase())) return
```
```ts
              // cap-mail-volume, after the closed check; move `const to = …` above it
              if (ctx.path === '/sign-up/email' && deps.users.people.isBanned(to)) {
                throw new APIError('FORBIDDEN', { message: "Registration isn't available for this address." })
              }
```
```ts
            // databaseHooks user.create.before, second check
            if ((user as { isAnonymous?: boolean | null }).isAnonymous !== true && deps.users.people.isBanned(user.email)) {
              throw new APIError('FORBIDDEN', { message: "Registration isn't available for this address." })
            }
```

`sqlite.ts` `listUsers`: `where` becomes `1 = 1`; both SELECTs add `au.isAnonymous AS anon, au.email AS email, ${personVisibleSql('u')} AS visible`; the row type and mapping add:

```ts
        id: r.id,
        isGuest: r.anon === 1,
        isWaiting: r.visible === 0,
        banDomain: r.email && r.anon !== 1 ? bannableDomain(r.email) : null,
```

Extend the `Page<…>` element type in `repository.ts` the same way. `ReviewEntry` gains `banDomain: string | null`, mapped in `listReview` as `r.anon === 1 ? null : bannableDomain(r.email)`.

- [ ] **Step 4: Run all and commit**

Run: `(cd core && npx vitest run && npx tsc --noEmit)` — expected: all pass. Tests that pin `/admin/users` or `/admin-api/users` rows get the new fields; one that pinned "guests are not listed" now pins that they are.

```bash
git add core/src/domain/bans.ts core/test/bans.test.ts $(git diff --name-only -- core)
git commit -m "feat(core): ban addresses and domains; delete-and-ban in one step"
```

---

### Task 7: Daily review mail

**Files:**
- Create: `core/src/review-mail.ts`
- Modify: `core/src/server.ts` (`sweepLoop`)
- Test: `core/test/review-mail.test.ts`

**Interfaces:**
- Produces: `mailReview(input: { people: Pick<SqlitePeople, 'countReview'>; settings: Pick<Repository, 'getSetting' | 'setSetting'>; mailer: Mailer | null; adminEmails: ReadonlySet<string>; webOrigin: string; now: number }): Promise<boolean>`.

- [ ] **Step 1: Write the failing test**

```ts
import { test, expect } from 'vitest'
import { mailReview } from '../src/review-mail.ts'
import { makeTestApp } from './approval-helper.ts'

const H = 3600_000
test('at most one mail a day while someone waits; a failed send is retried', async () => {
  const t = await makeTestApp()
  let fail = false
  const sent: string[] = []
  const mailer = { send: async (to: string, _s: string, text: string) => { if (fail) throw new Error('smtp down'); sent.push(`${to} ${text}`) } }
  const run = (now: number) => mailReview({ people: t.repo.people, settings: t.repo, mailer, adminEmails: new Set(['boss@x.test', 'two@x.test']), webOrigin: 'https://web.test', now })
  const t0 = Date.parse('2026-12-28T10:00:00Z')
  expect(await run(t0)).toBe(false) // nobody waits
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'hi' })
  fail = true
  await expect(run(t0 + H)).rejects.toThrow('smtp down')
  fail = false
  expect(await run(t0 + 2 * H)).toBe(true)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('boss@x.test, two@x.test')
  expect(sent[0]).toContain('https://web.test/admin/review')
  expect(await run(t0 + 3 * H)).toBe(false)
  expect(await run(t0 + 26 * H)).toBe(true) // still waiting a day later
  expect(await mailReview({ people: t.repo.people, settings: t.repo, mailer: null, adminEmails: new Set(['boss@x.test']), webOrigin: '', now: t0 + 60 * H })).toBe(false)
})
```

- [ ] **Step 2: Run to see it fail** — expected: cannot find `review-mail.ts`.

- [ ] **Step 3: Implement**

```ts
import type { Mailer } from './mail.ts'
import type { Repository } from './domain/repository.ts'
import type { SqlitePeople } from './storage/people-sqlite.ts'

const DAY_MS = 24 * 60 * 60_000
const LAST = 'review_mailed_at'

// Tells the admins that people are waiting, at most once a day for as long as someone
// is. It remembers only when it last wrote: a "done" flag would need every path that
// empties the list to clear it.
export async function mailReview(input: {
  people: Pick<SqlitePeople, 'countReview'>; settings: Pick<Repository, 'getSetting' | 'setSetting'>
  mailer: Mailer | null; adminEmails: ReadonlySet<string>; webOrigin: string; now: number
}): Promise<boolean> {
  const { mailer, adminEmails, settings, now } = input
  if (!mailer || adminEmails.size === 0) return false
  const waiting = input.people.countReview()
  if (waiting === 0 || now - Number((await settings.getSetting(LAST)) ?? 0) < DAY_MS) return false
  const text = `${waiting === 1 ? '1 person is' : `${waiting} people are`} waiting for approval: ${input.webOrigin}/admin/review`
  // ONE mail to all: sent one by one, a broken address would leave the time unsaved and
  // mail the others again every hour.
  await mailer.send([...adminEmails].join(', '), 'People are waiting for approval', text)
  await settings.setSetting(LAST, String(now))
  return true
}
```

`server.ts`, in `sweepLoop` after the existing `try`/`catch`, on its own so neither blocks the other:

```ts
  try {
    await mailReview({ people: repo.people, settings: repo, mailer, adminEmails: config.adminEmails, webOrigin: config.webOrigin, now: Date.now() })
  } catch (err) {
    console.error('review mail failed:', err instanceof Error ? err.message : err)
  }
```

- [ ] **Step 4: Run all and commit**

```bash
git add core/src/review-mail.ts core/src/server.ts core/test/review-mail.test.ts
git commit -m "feat(core): mail admins once a day while people wait for approval"
```

---

### Task 8: Web, MCP and docs

**Files:**
- Modify: `web/src/lib/api.ts`, `web/src/routes/+page.server.ts`, `web/src/routes/+page.svelte`, `web/src/routes/post/[id]/+page.server.ts`, `web/src/routes/post/[id]/+page.svelte`, `web/src/routes/u/[handle]/following/+page.server.ts`, `web/src/lib/AccountMenu.svelte`, `web/src/routes/admin/+layout.server.ts`, `web/src/routes/admin/+layout.svelte`, `web/src/routes/admin/users/+page.server.ts`, `web/src/routes/admin/users/+page.svelte`, `web/src/routes/admin/settings/+page.server.ts`, `web/src/routes/admin/settings/+page.svelte`, `mcp/src/tools.ts`, `docs/superpowers/documentation/API.md`, `docs/superpowers/documentation/RUNNING.md`
- Create: `web/src/routes/admin/review/+page.server.ts`, `web/src/routes/admin/review/+page.svelte`, `web/src/routes/admin/bans/+page.server.ts`, `web/src/routes/admin/bans/+page.svelte`
- Test: `web/src/routes/admin/review/review.test.ts`, additions to `page.actions.test.ts`, `page.load.test.ts`, `reply.actions.test.ts`, `mcp/test/tools.test.ts`

**Interfaces:**
- Consumes: every route from Tasks 2, 5 and 6.
- Produces (`web/src/lib/api.ts`): `createPost(...): Promise<{ held: boolean }>`, `getHeldPosts(f)`, `deleteHeldPost(f, id)`, `getReview(f, opts)`, `approvePerson(f, seen)`, `deletePerson(f, id)`, `banPerson(f, id, domain)`, `deleteWaitingGuests(f)`, `getBans(f)`, `addBan(f, kind, value)`, `liftBan(f, kind, value)`.

- [ ] **Step 1: Write the failing tests**

`web/src/routes/admin/review/review.test.ts`:

```ts
import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions } from './+page.server.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
const { default: Page } = await import('./+page.svelte')

const entry = { id: 'u1', handle: 'new', displayName: 'New Person', email: 'n@x.test', isGuest: false, banDomain: 'x.test', createdAt: '2026-12-28T00:00:00.000Z',
  posts: [{ id: 'h1', content: 'hi', contentHtml: '<p>hi</p>', inReplyToId: null, createdAt: '2026-12-28T00:00:00.000Z' }] }
const event = (fields: [string, string][], fetch: ReturnType<typeof vi.fn>) => ({
  request: new Request('http://x/admin/review', { method: 'POST', body: new URLSearchParams(fields) }),
  fetch, url: new URL('http://x/admin/review'), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
})

test('the page carries what was shown, and works as plain forms', () => {
  const { body } = render(Page, { props: { data: { items: [entry], total: 1, nextCursor: null, who: '', cursor: undefined }, form: null } } as never)
  expect(body).toContain('n@x.test')
  const value = JSON.stringify({ id: 'u1', handle: 'new', displayName: 'New Person', postIds: ['h1'] }).replaceAll('"', '&quot;')
  expect(body).toContain(value)
  expect(body).toContain('Also block everyone at x.test')
})

test('approve sends exactly what was shown; each person succeeds or fails alone', async () => {
  const fetch = vi.fn(async (url: string) => url.includes('u2')
    ? new Response(JSON.stringify({ error: 'This person changed their name or posted again. Look again before approving.' }), { status: 409 })
    : new Response(JSON.stringify({ published: 1, dropped: 2 })))
  const seen = (id: string) => JSON.stringify({ id, handle: id, displayName: id, postIds: ['h1'] })
  const res = await actions.approve(event([['person', seen('u1')], ['person', seen('u2')]], fetch) as never)
  expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ handle: 'u1', displayName: 'u1', postIds: ['h1'] })
  expect(res).toEqual({ results: [
    { name: '@u1', ok: true, message: 'approved, 1 post published, 2 replies dropped because the post they answer is gone' },
    { name: '@u2', ok: false, message: 'This person changed their name or posted again. Look again before approving.' }
  ] })
})
```

`page.actions.test.ts`:

```ts
test('compose from a tab lands back on it with the waiting notice when the post is held', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ held: true }), { status: 202 }))
	const event = { ...sessionedEvent(formRequest('compose', { content: 'hi' }), fetch), url: new URL('http://x/?tab=local&/compose') }
	await expect(actions.compose(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=local&held=1' })
})
```

`post/[id]/reply.actions.test.ts`:

```ts
test('a held reply returns to the conversation with the waiting notice', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ held: true }), { status: 202 }))
	await expect(actions.reply(sessionedEvent({ content: 'a reply' }, fetch) as never)).rejects.toMatchObject({ status: 303, location: '/post/post-1?held=1' })
})
```

`page.load.test.ts` — the home load now reads cookies: add `cookies: { getAll: () => [] }` to every existing `load({ … })` call, and:

```ts
test('a waiting person sees their own river and their waiting posts', async () => {
	const fetch = vi.fn(async (input: unknown, _init?: RequestInit) =>
		String(input).includes('/me/held-posts')
			? new Response(JSON.stringify({ posts: [{ id: 'h1', content: 'hi', inReplyToId: null, createdAt: '2026-12-28T00:00:00.000Z' }] }))
			: river([], null))
	const me = { user: { id: 'u1', handle: 'new' }, isAnonymous: false, isWaiting: true }
	const result = (await load({ fetch, url: new URL('http://x/'), parent: async () => ({ me }), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] } } as never)) as { held: { id: string; contentHtml: string }[]; coreDown?: boolean }
	expect(result.coreDown).toBeUndefined()
	expect(result.held).toMatchObject([{ id: 'h1', contentHtml: expect.stringContaining('hi') }])
	const call = fetch.mock.calls.find(([u]) => String(u).includes('followed_by=new'))!
	expect(new Headers(call[1]?.headers).get('cookie')).toBe('rsc.session_token=s1')
})
```

`mcp/test/tools.test.ts`, in `describe('rsc_post')`:

```ts
  it('says so when the post waits for approval', async () => {
    stubFetch(202, { held: true })
    const r = await toolHandlers.post({ content: 'hello' }, cfgOne)
    expect(textOf(r)).toBe('Waiting for review: an admin has to approve this account before its posts are public.')
    expect(r.isError).toBeUndefined()
  })
```

- [ ] **Step 2: Run to see them fail** — `(cd web && env -u CORE_API_URL npx vitest run)` and `(cd mcp && npx vitest run)`.

- [ ] **Step 3: API client** — in `web/src/lib/api.ts`, `createPost` returns `Promise<{ held: boolean }>` and ends with `return { held: res.status === 202 }`. `getMe`'s two inline types gain `isWaiting?: boolean`; `AdminSettings` gains `approvalRequired: boolean` and the patch body `approvalRequired?: boolean`; `AdminUserRow` gains `id: string; isGuest: boolean; isWaiting: boolean; banDomain: string | null`. Add:

```ts
// --- approval, review, bans ----------------------------------------------------

export interface HeldPost { id: string; content: string; inReplyToId: string | null; createdAt: string }
export interface ReviewEntry { id: string; handle: string; displayName: string; email: string | null; isGuest: boolean; banDomain: string | null; createdAt: string; posts: HeldPost[] }
export interface SeenPerson { id: string; handle: string; displayName: string; postIds: string[] }
export interface BanResult { removedSignUps: number; stillActive: string[] }
export interface Ban { kind: 'email' | 'domain'; value: string; createdAt: string }

async function call<T>(f: typeof fetch, method: string, path: string, body?: unknown): Promise<T> {
	const res = await f(`${base()}${path}`, {
		method,
		...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	})
	if (!res.ok) throw new Error(await errorMessage(res, `${method} ${path} failed (${res.status})`))
	return (await res.json()) as T
}

export const getHeldPosts = async (f: typeof fetch) => (await call<{ posts: HeldPost[] }>(f, 'GET', '/me/held-posts')).posts
export const deleteHeldPost = (f: typeof fetch, id: string) => call(f, 'DELETE', `/me/held-posts/${encodeURIComponent(id)}`)
export const getReview = (f: typeof fetch, o: { cursor?: string; who?: string; limit?: number } = {}) => {
	const q = new URLSearchParams()
	if (o.cursor) q.set('cursor', o.cursor)
	if (o.who === 'registered') q.set('who', 'registered')
	if (o.limit) q.set('limit', String(o.limit))
	return call<{ items: ReviewEntry[]; nextCursor: string | null; total: number }>(f, 'GET', `/admin/review?${q}`)
}
export const approvePerson = (f: typeof fetch, { id, ...seen }: SeenPerson) =>
	call<{ published: number; dropped: number }>(f, 'POST', `/admin/review/${encodeURIComponent(id)}/approve`, seen)
export const deletePerson = (f: typeof fetch, id: string) => call(f, 'DELETE', `/admin/people/${encodeURIComponent(id)}`)
export const banPerson = (f: typeof fetch, id: string, domain: boolean) => call<BanResult>(f, 'POST', `/admin/people/${encodeURIComponent(id)}/ban`, { domain })
export const deleteWaitingGuests = (f: typeof fetch) => call<{ deleted: number }>(f, 'DELETE', '/admin/review/guests')
export const getBans = async (f: typeof fetch) => (await call<{ bans: Ban[] }>(f, 'GET', '/admin/bans')).bans
export const addBan = (f: typeof fetch, kind: string, value: string) => call<BanResult>(f, 'POST', '/admin/bans', { kind, value })
export const liftBan = (f: typeof fetch, kind: string, value: string) => call(f, 'DELETE', '/admin/bans', { kind, value })
```

- [ ] **Step 4: The waiting person's pages**

`+page.server.ts` (home). Load takes `cookies`; before the `try`:

```ts
	const authed = authedFetch(fetch, url.origin, cookieHeader(cookies))
	// The personal lens needs the session: core hides someone who is waiting for
	// approval from everybody but themselves.
	const riverFetch = tab === 'personal' ? authed : fetch
	const heldFlash = url.searchParams.get('held') === '1'
	// Not gated on me.isWaiting: posts stay held when their author is approved another
	// way (the setting turned off), and must stay visible and deletable.
	const held = me ? await getHeldPosts(authed).catch(() => []) : []
	const waiting = { heldFlash, held: held.map((p) => ({ ...p, contentHtml: renderPostHtml({ content: p.content, source: 'local' }) })) }
```

`getLogicalTimeline(riverFetch, …)`; spread `...waiting` into both returned objects. Compose:

```ts
		let held: boolean
		try {
			const f = await ensureSessionFetch(event)
			held = (await createPost(f, { content })).held
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'createPost failed' })
		}
		const home = tabHome(event.url)
		throw redirect(303, held ? `${home}${home.includes('?') ? '&' : '?'}held=1` : home)
```

and a new action:

```ts
	deleteHeld: async (event) => {
		const id = String((await event.request.formData()).get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		try {
			await deleteHeldPost(authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies)), id)
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'delete failed' })
		}
		throw redirect(303, tabHome(event.url))
	},
```

`+page.svelte`, after the `{#if form?.error}` line:

```svelte
		{#if data.heldFlash}<p class="notice confirm" role="status">Your post is waiting for review. Only you can see it.</p>{/if}
		{#if data.held?.length}
			<section class="held" aria-labelledby="held-h">
				<h3 id="held-h">Waiting for review</h3>
				<p class="field-hint">An admin approves new people once. Then these are published. Until then only you can see them.</p>
				<ul>
					{#each data.held as p (p.id)}
						<li>
							<PostBody post={p} />
							{#if p.inReplyToId}<a class="source" href="/post/{p.inReplyToId}">in reply to</a>{/if}
							<form method="POST" action="?tab={data.tab}&/deleteHeld" use:enhance>
								<input type="hidden" name="id" value={p.id} />
								<button class="danger-link" type="submit">Delete</button>
							</form>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
```

and add a `<style>` block (the page has none):

```css
	.held { border-top: 2px solid var(--color-divider); padding-top: var(--space-md); margin-bottom: var(--space-lg); }
	.held ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-md); }
```

`post/[id]/+page.server.ts`: the reply action reads `held` the same way and redirects to `/post/${event.params.id}${held ? '?held=1' : ''}`; load takes `url` and returns `heldFlash: url.searchParams.get('held') === '1'` in both branches; `post/[id]/+page.svelte` shows the same flash line under its `coreDown` notice. `u/[handle]/following/+page.server.ts`: above the `try`, `const f = isOwner ? authedFetch(fetch, url.origin, cookieHeader(cookies)) : fetch`, used for `getFollowing`, `getLogicalRiverOrEmpty` and `getOwnerFollowing`. `AccountMenu.svelte`: `Me` gains `isWaiting?: boolean`; wrap "Your lens" in `{#if !me.isWaiting}…{/if}`.

- [ ] **Step 5: Admin pages**

`admin/+layout.server.ts` returns `{ waiting: await getReview(authedFetch(fetch, url.origin, cookieHeader(cookies)), { limit: 1 }).then((r) => r.total).catch(() => 0) }` (load takes `parent, fetch, url, cookies`; the admin check stays first). `admin/+layout.svelte`: props `{ data, children }`; `tabs` becomes `$derived([...])` with, after Overview, `{ href: '/admin/review', label: data.waiting ? \`Review (${data.waiting})\` : 'Review' }`, and `{ href: '/admin/bans', label: 'Bans' }` after Users.

`admin/review/+page.server.ts`:

```ts
import { fail } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '$lib/server/session'
import { renderPostHtml } from '$lib/server/render'
import { getReview, approvePerson, deletePerson, banPerson, deleteWaitingGuests, type SeenPerson } from '$lib/api'
import type { Actions, PageServerLoad, RequestEvent } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = authedFetch(fetch, url.origin, cookieHeader(cookies))
	const who = url.searchParams.get('who') === 'registered' ? 'registered' : ''
	const cursor = url.searchParams.get('cursor') ?? undefined
	const page = await getReview(f, { cursor, who })
	return {
		...page,
		who,
		cursor,
		items: page.items.map((e) => ({ ...e, posts: e.posts.map((p) => ({ ...p, contentHtml: renderPostHtml({ content: p.content, source: 'local' }) })) }))
	}
}

const fetcher = (event: RequestEvent) => authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Every action takes the people as they were SHOWN (name and post ids), one value per
// person, so single and bulk submits are the same form. Sequential: each write takes
// core's one database lock anyway, and results keep their order.
async function each(event: RequestEvent, act: (f: typeof fetch, p: SeenPerson, form: FormData) => Promise<string>) {
	const form = await event.request.formData()
	const f = fetcher(event)
	const results: { name: string; ok: boolean; message: string }[] = []
	for (const raw of form.getAll('person')) {
		let p: SeenPerson
		try {
			p = JSON.parse(String(raw)) as SeenPerson
		} catch {
			return fail(400, { error: 'invalid selection' })
		}
		try {
			results.push({ name: `@${p.handle}`, ok: true, message: await act(f, p, form) })
		} catch (err) {
			results.push({ name: `@${p.handle}`, ok: false, message: err instanceof Error ? err.message : 'failed' })
		}
	}
	return { results }
}

export const actions = {
	approve: (event) =>
		each(event, async (f, p) => {
			const r = await approvePerson(f, p)
			const dropped = r.dropped ? `, ${plural(r.dropped, 'reply', 'replies')} dropped because the post they answer is gone` : ''
			return `approved, ${plural(r.published, 'post', 'posts')} published${dropped}`
		}),
	remove: (event) =>
		each(event, async (f, p) => {
			await deletePerson(f, p.id)
			return 'deleted'
		}),
	ban: (event) =>
		each(event, async (f, p, form) => {
			const r = await banPerson(f, p.id, form.get('domain') === '1')
			return `deleted and banned${r.stillActive.length ? `. Still active with a matching address: ${r.stillActive.join(', ')}` : ''}`
		}),
	clearGuests: async (event) => {
		try {
			const { deleted } = await deleteWaitingGuests(fetcher(event))
			return { results: [{ name: 'Waiting guests', ok: true, message: `${deleted} deleted` }] }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'delete failed' })
		}
	}
} satisfies Actions
```

`admin/review/+page.svelte`:

```svelte
<script lang="ts">
	import { enhance } from '$app/forms'
	import PostBody from '$lib/PostBody.svelte'
	import RelativeTime from '$lib/RelativeTime.svelte'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	type Loose = { error?: string; results?: { name: string; ok: boolean; message: string }[] }
	const outcome = $derived(form as Loose | null)
	// An action URL replaces the query string, so carry the page and filter along;
	// otherwise a no-JS submit from page 2 lands on page 1.
	const here = $derived(`${data.cursor ? `&cursor=${encodeURIComponent(data.cursor)}` : ''}${data.who ? '&who=registered' : ''}`)
	const seen = (e: PageData['items'][number]) =>
		JSON.stringify({ id: e.id, handle: e.handle, displayName: e.displayName, postIds: e.posts.map((p) => p.id) })
</script>

<svelte:head><title>Admin · Review — RSC</title></svelte:head>

<h2>Review</h2>
<p class="field-hint">New people and guests. Nobody else sees them or their posts until you approve them.</p>

{#if outcome?.error}<p class="error" role="alert">{outcome.error}</p>{/if}
{#if outcome?.results}
	{#if outcome.results.length === 0}<p class="notice" role="status">Nothing selected.</p>{/if}
	<ul class="bulk-outcomes" role="status">
		{#each outcome.results as r (r.name)}<li class:error={!r.ok}>{r.name}: {r.message}</li>{/each}
	</ul>
{/if}

<p class="subnav">
	<a href="/admin/review" aria-current={data.who ? undefined : 'page'}>Everyone ({data.total})</a> ·
	<a href="/admin/review?who=registered" aria-current={data.who ? 'page' : undefined}>Registered only</a>
</p>

{#if data.items.length === 0}
	<p class="notice">Nobody is waiting.</p>
{:else}
	<ul class="people">
		{#each data.items as e (e.id)}
			<li>
				<label><input type="checkbox" form="bulk" name="person" value={seen(e)} /> <strong>{e.displayName}</strong> @{e.handle}</label>
				<p class="field-hint">{e.isGuest ? 'guest' : e.email} · joined <RelativeTime datetime={e.createdAt} /></p>
				{#each e.posts as p (p.id)}
					<div class="held-post">
						<PostBody post={p} />
						{#if p.inReplyToId}<a class="source" href="/post/{p.inReplyToId}">in reply to</a>{/if}
					</div>
				{:else}
					<p class="field-hint">No posts yet.</p>
				{/each}
				<form method="POST" action="?/approve{here}" class="row" use:enhance>
					<input type="hidden" name="person" value={seen(e)} />
					<button type="submit" aria-label="Approve @{e.handle}">Approve</button>
				</form>
				<form method="POST" action="?/remove{here}" class="row" use:enhance>
					<input type="hidden" name="person" value={seen(e)} />
					<details class="confirm-gate">
						<summary><span class="action-name">Delete</span></summary>
						<p class="consequence">Delete @{e.handle} and their posts? This can't be undone.</p>
						<button type="submit" aria-label="Confirm delete @{e.handle}">Confirm delete</button>
						{#if !e.isGuest}
							{#if e.banDomain}
								<label class="domain"><input type="checkbox" name="domain" value="1" /> Also block everyone at {e.banDomain}</label>
							{/if}
							<button type="submit" formaction="?/ban{here}" aria-label="Delete and ban @{e.handle}">Delete and ban</button>
						{/if}
					</details>
				</form>
			</li>
		{/each}
	</ul>

	<form id="bulk" method="POST" action="?/approve{here}" class="bulk-bar" use:enhance>
		<button type="submit">Approve selected</button>
		<details class="confirm-gate">
			<summary><span class="action-name">Delete selected</span></summary>
			<p class="consequence">Delete the selected people and their posts? This can't be undone.</p>
			<button type="submit" formaction="?/remove{here}">Confirm delete selected</button>
			<button type="submit" formaction="?/ban{here}">Delete and ban selected</button>
		</details>
	</form>
	<form method="POST" action="?/clearGuests{here}" class="bulk-bar" use:enhance>
		<details class="confirm-gate">
			<summary><span class="action-name">Delete all waiting guests</span></summary>
			<p class="consequence">Delete every guest who is waiting, on all pages, with their posts? This can't be undone.</p>
			<button type="submit">Confirm delete all waiting guests</button>
		</details>
	</form>
	{#if data.nextCursor}<p><a href="?cursor={encodeURIComponent(data.nextCursor)}{data.who ? '&who=registered' : ''}">Next page</a></p>{/if}
{/if}

<style>
	.people { list-style: none; margin: 0; padding: 0; }
	.people > li { border-top: 1px solid var(--color-divider); padding: var(--space-md) 0; }
	.held-post { border-left: 2px solid var(--color-divider); padding-left: var(--space-md); margin: var(--space-sm) 0; }
	.row { display: inline-block; margin-right: var(--space-md); vertical-align: top; }
	.domain { display: flex; align-items: center; gap: var(--space-xs); margin: var(--space-sm) 0; }
</style>
```

The rules for `.confirm-gate`, `.consequence`, `.action-name`, `.bulk-bar` and `.bulk-outcomes` are scoped per page here, not global: copy them from the `<style>` of `admin/users/+page.svelte` into this one.

(`clearGuests` lives on `/admin/review/guests` in core; Hono matches `/admin/review/:id/approve` separately, so there is no clash.)

`admin/bans/+page.server.ts`:

```ts
import { fail } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '$lib/server/session'
import { getBans, addBan, liftBan } from '$lib/api'
import type { Actions, PageServerLoad, RequestEvent } from './$types'

const fetcher = (e: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))

export const load: PageServerLoad = async (event) => ({ bans: await getBans(fetcher(event)) })

export const actions = {
	add: async (event) => {
		const value = String((await event.request.formData()).get('value') ?? '').trim()
		// "@example.com" and "example.com" are domains; anything before an @ is an address.
		const kind = value.lastIndexOf('@') > 0 ? 'email' : 'domain'
		try {
			const r = await addBan(fetcher(event), kind, value)
			return { added: value, ...r }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'could not add the ban' })
		}
	},
	lift: async (event) => {
		const form = await event.request.formData()
		try {
			await liftBan(fetcher(event), String(form.get('kind')), String(form.get('value')))
			return { lifted: String(form.get('value')) }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'could not lift the ban' })
		}
	}
} satisfies Actions
```

`admin/bans/+page.svelte`:

```svelte
<script lang="ts">
	import { enhance } from '$app/forms'
	import RelativeTime from '$lib/RelativeTime.svelte'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	type Loose = { error?: string; added?: string; lifted?: string; removedSignUps?: number; stillActive?: string[] }
	const f = $derived(form as Loose | null)
</script>

<svelte:head><title>Admin · Bans — RSC</title></svelte:head>

<h2>Bans</h2>
<p class="field-hint">These addresses cannot register. Accounts that already exist keep working.</p>

{#if f?.error}<p class="error" role="alert">{f.error}</p>{/if}
{#if f?.added}
	<p class="notice confirm" role="status">
		Banned {f.added}.{#if f.removedSignUps} Unverified sign-ups removed: {f.removedSignUps}.{/if}{#if f.stillActive?.length} Still active with a matching address: {f.stillActive.join(', ')}.{/if}
	</p>
{/if}
{#if f?.lifted}<p class="notice confirm" role="status">Lifted the ban on {f.lifted}.</p>{/if}

<form method="POST" action="?/add" class="auth-form" use:enhance>
	<div class="field">
		<label for="ban-value">Email address or domain</label>
		<input id="ban-value" name="value" placeholder="name@example.com or example.com" maxlength="320" required />
		<p class="field-hint">An address also covers its variants (name+1@…). A domain covers its subdomains.</p>
	</div>
	<button>Ban</button>
</form>

{#if data.bans.length === 0}
	<p class="notice">No bans.</p>
{:else}
	<table class="table table-records">
		<thead><tr><th>Blocked</th><th>Kind</th><th>Since</th><th>Action</th></tr></thead>
		<tbody>
			{#each data.bans as b (`${b.kind} ${b.value}`)}
				<tr>
					<td data-label="Blocked">{b.value}</td>
					<td data-label="Kind">{b.kind}</td>
					<td data-label="Since"><RelativeTime datetime={b.createdAt} /></td>
					<td data-label="Action">
						<form method="POST" action="?/lift" use:enhance>
							<input type="hidden" name="kind" value={b.kind} />
							<input type="hidden" name="value" value={b.value} />
							<button type="submit" aria-label="Lift the ban on {b.value}">Lift</button>
						</form>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
```

`admin/users`: the Kind cell shows `{u.isGuest ? 'guest' : u.kind}{u.isWaiting ? ' · waiting' : ''}`. One `ban` action serves the row and the bulk form; it takes `handle` values plus an `id:<handle>` field for each. So each row's confirm-gate form gains `<input type="hidden" name="id:{u.handle}" value={u.id} />` and, unless the row is a guest, the domain checkbox (as in Review, from `u.banDomain`) and `<button type="submit" formaction="?/ban{the cursor suffix the existing actions use}">Delete and ban</button>`. Each selectable row also adds `<input type="hidden" form="bulk-delete-users" name="id:{u.handle}" value={u.id} />`, and the bulk confirm-gate gains `<button formaction="?/ban{same suffix}">Delete and ban selected</button>`. Server action:

```ts
	ban: async (event) => {
		const form = await event.request.formData()
		const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
		const bulkDeleteResults: { handle: string; ok: boolean; error?: string; note?: string }[] = []
		for (const handle of form.getAll('handle').map(String)) {
			try {
				// Only the row form has the domain checkbox.
				const r = await banPerson(f, String(form.get(`id:${handle}`) ?? ''), form.get('domain') === '1')
				bulkDeleteResults.push({ handle, ok: true, note: r.stillActive.length ? `Still active with a matching address: ${r.stillActive.join(', ')}` : undefined })
			} catch (err) {
				bulkDeleteResults.push({ handle, ok: false, error: err instanceof Error ? err.message : 'ban failed' })
			}
		}
		return { bulkDeleteResults }
	}
```

The outcome list prints `{r.ok ? `deleted${r.note ? `. ${r.note}` : ''}` : r.error}`.

`admin/settings`: in "Who can take part", first field:

```svelte
	<div class="field">
		<label class="switch"><input name="approvalRequired" type="checkbox" checked={data.settings.approvalRequired} /> New people need approval</label>
		<p class="field-hint">Posts from new accounts and guests stay hidden until you approve the person under Review. While this is off, whoever posts counts as approved.</p>
	</div>
```

and in the action, inside the `form.has('switches')` object, `approvalRequired: form.has('approvalRequired')`. Extend the existing settings-action test with the third field.

- [ ] **Step 6: MCP and docs**

`mcp/src/tools.ts`, before `const created = …`: 

```ts
    if ((res.data as { held?: boolean }).held) return ok('Waiting for review: an admin has to approve this account before its posts are public.')
```

`rsc_post` description: "Publish a post to RSC, or a reply when inReplyTo is set. On an approved account this is PUBLIC at once and federates to subscribers over RSS; it cannot be undone from here. A new account's posts wait for an admin first."

`API.md`: under create, "`202 {"held": true}` instead of `201`: the account is not approved yet; the post waits for an admin. `409`: 10 posts are already waiting." Add the 5-renames and 60-follows hourly limits beside the posting limit. `RUNNING.md`: a paragraph "New people wait for approval" (Review, the daily mail to `RSC_ADMIN_EMAIL`, bans, the setting), and add `# → 202 {"held":true}` after the guest `POST /posts` command in the walkthrough (the `# → 201` further down belongs to the federation call; leave it).

- [ ] **Step 7: Verify in the running app**

Run all suites and type checks for core, web and mcp. Then start core and web locally (as in the spam-limits work: `RSC_DB` in the job's temp folder, core on 18787, web on 15173, `RSC_ADMIN_EMAIL=boss@x.test`) and check by hand:

1. A guest posts: flash, "Waiting for review" panel, nothing on `?tab=local` in another browser session.
2. A freshly registered account opens `/`: no "Can't load this page".
3. The admin approves: the post appears; `/users/rss.xml` holds a registered person's post and not a guest's.
4. Review, Users and Bans with JavaScript off.

- [ ] **Step 8: Commit**

```bash
git add web/src/routes/admin/review web/src/routes/admin/bans $(git diff --name-only -- web mcp docs)
git commit -m "feat(web,mcp): review, bans and waiting posts"
```

---

## After the last task

- `/ponytail-review` on the whole diff, a whole-branch review, `graphify update .`, push.
- Time migration 28 on a synthetic 100k-item database, as was done for migration 27.
- Merge and deploy only when rmdes says so. Then the spec's rollout: rsc.rmendes.net first, "Delete and ban" the kavel account, approve the genuine people who never posted.
