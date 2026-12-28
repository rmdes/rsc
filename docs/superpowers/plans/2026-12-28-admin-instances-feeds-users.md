# Admin: Instances, Feeds and Users Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three matching admin pages (instances, feeds, users) where Delete is one step from any state.

**Architecture:** Core gains one delete command (`logical/delete-source.ts`) over the existing `removeSourceEvidence`, and one classification of every source as instance, author feed or feed (`logical/membership.ts`). Web gets one shared component for instances and feeds, and a users page of the same shape. The old Reap and Purge go.

**Tech Stack:** Hono, better-sqlite3, SvelteKit (Svelte 5 runes), vitest. No new dependency, no migration.

**Spec:** `docs/superpowers/specs/2026-12-28-admin-instances-feeds-users-design.md` rev 2. **Branch:** `feat/admin-things`, on `main` at `891494c`.

**The code below has run.** It was built in a scratch copy: core 1277 tests, web 384 tests, both type checks clean, and the pages used in a browser at 1280px, at 375px and without JavaScript. The diffs are therefore exact. Apply them, then review them as you would any other change.

## Global Constraints

- `core/src` runs on Node type stripping: no parameter properties, no enums, `.ts` in import paths.
- Every form works without JavaScript. No raw hex; colours come from `web/src/app.css`. Follow `design-system/rsc/MASTER.md`.
- The words reap, purge, tombstone and orphan never reach the pages.
- "Also delete the N other feeds they added" is unticked by default.
- A delete may block core for at most 2 seconds. Slower on real data: stop and revise the spec.
- Never `git add -A`. No attribution lines in commits.
- Commands run from the worktree root. A worktree inside the main checkout falls back to that checkout's `node_modules`, so run `npm ci` first.

## Refinements to the spec, found while building

1. "Delete and ban" has the same "other feeds" tick box as Delete: a spammer is the case that needs it most.
2. An author feed opens on its instance's page, with Pause, Quarantine and Block but no Delete.
3. The key-authed API keeps its undocumented `governance` and `orphan` list filters. The new pages use the new `instance` and `feed` ones.
4. An instance row shows its last fetch instead of its number of authors; the opened instance lists them.

## Measured

Synthetic database on a laptop: a feed with 5,000 posts deletes in 1.0 s, an instance with 100 authors and 3,000 posts in 0.7 s. Task 4 repeats this on real data.

---

### Task 1: Core — classify, delete, list

**Files:**
- Create: `core/src/logical/delete-source.ts`, `core/test/admin-sources.test.ts`
- Modify: `core/src/logical/{membership,tombstones,verification,acquisition,store,types}.ts`, `core/src/domain/{source-repository,service,repository,types}.ts`, `core/src/storage/{source-sqlite,sqlite,people-sqlite}.ts`, `core/src/api/{app,review-routes}.ts`
- Modify tests whose rule changed: `logical-membership`, `source-admin-api`, `source-cascade`, `source-lifecycle`, `source-reads`

**Interfaces (produced):**
- `POST /admin/sources/:id/delete` `{ commandId, block }` → `{ kind: 'deleted', canonicalUrl, blocked, posts, followers, authors, keptAuthors }`; 404 unknown; 409 for the author feed of a connected instance or a reused command id.
- `GET /admin/sources?filter=instance|feed&q=`; every item gains `group`, `status`, `name`, `lastFetchedAt`. `GET /admin/sources/:id` gains `deletePreview` (null when Delete is refused).
- `GET /admin/sources/:id/items`: each item gains `title`, `excerpt`.
- `GET /admin/people?q=`, `GET /admin/people/:id` → `{ person, email, postCount, posts, held, feedsGone, otherFeeds }`; `DELETE /admin/people/:id?feeds=1`; `POST /admin/people/:id/ban` accepts `feeds`.
- `unblock` returns a source to allowed.

- [ ] **Step 1: Apply only the new test and see it fail**

```bash
npm ci
P=docs/superpowers/plans/2026-12-28-admin-instances-feeds-users.md
sed -n '/^````diff task1$/,/^````$/p' $P | sed '1d;$d' | git apply --include=core/test/admin-sources.test.ts
(cd core && npx vitest run test/admin-sources.test.ts)
```
Expected: FAIL, for example `POST /admin/sources/:id/delete` answers 400 `action invalid`.

- [ ] **Step 2: Apply the implementation**

```bash
rm core/test/admin-sources.test.ts
sed -n '/^````diff task1$/,/^````$/p' docs/superpowers/plans/2026-12-28-admin-instances-feeds-users.md | sed '1d;$d' | git apply --index
```

- [ ] **Step 3: Run everything in core**

Run: `(cd core && npx vitest run && npx tsc --noEmit)`
Expected: all pass, no type errors.

- [ ] **Step 4: Commit**

```bash
git commit -m "feat(core): delete a source from any state; list sources as instances and feeds"
```

````diff task1
diff --git a/core/src/api/app.ts b/core/src/api/app.ts
index 3c35e43..902510c 100644
--- a/core/src/api/app.ts
+++ b/core/src/api/app.ts
@@ -486,8 +486,8 @@ export function createApp(deps: { service: Service; bus: EventBus; token: string
     if (args instanceof Response) return args
     const filter = c.req.query('filter')
-    if (filter !== undefined && filter !== 'governance' && filter !== 'orphan') return c.json({ error: 'filter invalid' }, 400)
+    if (filter !== undefined && filter !== 'instance' && filter !== 'feed' && filter !== 'governance' && filter !== 'orphan') return c.json({ error: 'filter invalid' }, 400)
     const q = c.req.query('q')
     if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
-    return c.json(await v2repo.listSourceSummaries(args.cursor, args.limit, filter as 'governance' | 'orphan' | undefined, q))
+    return c.json(await v2repo.listSourceSummaries(args.cursor, args.limit, filter, q))
   })
 
@@ -534,4 +534,18 @@ export function createApp(deps: { service: Service; bus: EventBus; token: string
   // siblings above — a non-instance id (no approved federation relationship)
   // is Task 2's F2 gate, applied inside listSourceMembers/sourceMemberCounts.
+  // Before the /admin/sources/:id/:action catch-all below, like /reap above.
+  app.post('/admin/sources/:id/delete', jsonWrite, async (c) => {
+    const body = await readJsonBody(c)
+    if (!body || !isString(body.commandId, 1, 200) || typeof body.block !== 'boolean') return c.json({ error: 'body invalid' }, 400)
+    const id = c.req.param('id') ?? ''
+    const actorId = c.get('coreUser').id
+    const command = { actorScope: 'administrator' as const, actorId, commandId: body.commandId, requestFingerprint: fingerprintRequest(['delete', id, actorId, String(body.block)]) }
+    const result = await v2repo.deleteSource({ command, sourceId: id, block: body.block, now: new Date().toISOString() })
+    if (result.kind === 'deleted') return c.json(result)
+    if (result.kind === 'unknown') return c.json({ error: 'unknown source' }, 404)
+    if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
+    return c.json({ error: 'This author’s posts arrive with their instance. Delete or block the instance instead.' }, 409)
+  })
+
   app.get('/admin/sources/:id/members', async (c) => {
     const args = pageArgs(c)
diff --git a/core/src/api/review-routes.ts b/core/src/api/review-routes.ts
index b6858e8..9bbd60e 100644
--- a/core/src/api/review-routes.ts
+++ b/core/src/api/review-routes.ts
@@ -29,6 +29,19 @@ export function mountReviewRoutes(app: Hono, deps: { service: Service; adminEmai
   app.delete('/admin/review/guests', (c) => c.json({ deleted: service.deleteWaitingGuests() }))
 
+  app.get('/admin/people', (c) => {
+    const args = pageArgs(c)
+    if (args instanceof Response) return args
+    const q = c.req.query('q')
+    if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
+    return c.json(service.listUsers(args.cursor, args.limit, { people: true, q }))
+  })
+
+  app.get('/admin/people/:id', (c) => {
+    const detail = service.personDetail(c.req.param('id') ?? '')
+    return detail ? c.json(detail) : refused(c, 'unknown')
+  })
+
   app.delete('/admin/people/:id', async (c) => {
-    const r = await service.deletePerson(c.req.param('id') ?? '')
+    const r = await service.deletePerson(c.req.param('id') ?? '', { feeds: c.req.query('feeds') === '1' })
     if ('error' in r) return refused(c, r.error)
     return c.json({ ok: true })
@@ -38,10 +51,10 @@ export function mountReviewRoutes(app: Hono, deps: { service: Service; adminEmai
 
   app.post('/admin/people/:id/ban', jsonWrite, async (c) => {
-    const body = (await c.req.json().catch(() => null)) as { domain?: unknown } | null
+    const body = (await c.req.json().catch(() => null)) as { domain?: unknown; feeds?: unknown } | null
     if (!body) return c.json({ error: 'body invalid' }, 400)
     const id = c.req.param('id') ?? ''
     const email = service.people.emailOfPerson(id)
     if (email && isAdminAddress(email)) return c.json({ error: 'an admin cannot be banned' }, 409)
-    const r = await service.banPerson(id, body.domain === true)
+    const r = await service.banPerson(id, body.domain === true, { feeds: body.feeds === true })
     if ('error' in r) return refused(c, r.error)
     return c.json(r)
diff --git a/core/src/domain/repository.ts b/core/src/domain/repository.ts
index 74b27b0..e113a02 100644
--- a/core/src/domain/repository.ts
+++ b/core/src/domain/repository.ts
@@ -1,6 +1,6 @@
 import type { SqlitePeople } from '../storage/people-sqlite.ts'
-import type { User, Post, NewLocalUser, NewRemoteUser, Subscription, PushProtocol, Page } from './types.ts'
+import type { ListedUser, User, Post, NewLocalUser, NewRemoteUser, Subscription, PushProtocol, Page } from './types.ts'
 import type { LogicalStore } from '../logical/store.ts'
-import type { Cursor } from './source-repository.ts'
+import type { SourceRepository, Cursor } from './source-repository.ts'
 
 // The one store call the auth-user sweeps make (cascading account deletion).
@@ -9,4 +9,5 @@ export type AccountDeleter = Pick<LogicalStore, 'deleteLocalAccount'>
 export interface Repository {
   readonly people: SqlitePeople
+  readonly sources: Pick<SourceRepository, 'accountFeeds' | 'removeSources'>
   createLocalUser(u: NewLocalUser): Promise<User>
   createRemoteUser(u: NewRemoteUser): Promise<User>
@@ -23,5 +24,5 @@ export interface Repository {
   deleteAuthRows(authUserId: string): void
   instanceStats(v2: boolean): { registeredUsers: number; guests: number; remoteFeeds: number; posts: number }
-  listUsers(cursor: Cursor | undefined, limit: number): Page<{ handle: string; displayName: string; kind: 'local' | 'remote'; emailVerified: boolean | null; createdAt: string; feedUrl: string | null; id: string; isGuest: boolean; isWaiting: boolean; banDomain: string | null }>
+  listUsers(cursor: Cursor | undefined, limit: number, opts?: { people?: boolean; q?: string; id?: string }): Page<ListedUser>
   close(): void
   listFollowing(followerId: string): Promise<User[]>
diff --git a/core/src/domain/service.ts b/core/src/domain/service.ts
index a34d25e..4236e56 100644
--- a/core/src/domain/service.ts
+++ b/core/src/domain/service.ts
@@ -46,8 +46,13 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
   // The one way a local account goes away: core rows and login in one transaction, so
   // a crash cannot leave a working login behind.
-  function destroyAccount(user: { id: string; authUserId: string | null }): void {
+  // `feeds` also deletes the other feeds they added, listed first because their
+  // subscriptions go with the account.
+  function destroyAccount(user: { id: string; authUserId: string | null }, opts: { feeds?: boolean } = {}): void {
     repo.people.write(() => {
-      logical.deleteLocalAccount({ accountId: user.id, actorId: user.id, now: new Date().toISOString() })
+      const now = new Date().toISOString()
+      const others = opts.feeds ? repo.sources.accountFeeds(user.id).others.map((f) => f.id) : []
+      logical.deleteLocalAccount({ accountId: user.id, actorId: user.id, now })
       if (user.authUserId) repo.deleteAuthRows(user.authUserId)
+      repo.sources.removeSources(others, user.id, now)
     })
   }
@@ -68,5 +73,5 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
       })
     },
-    async banPerson(userId: string, wholeDomain: boolean): Promise<{ removedSignUps: number; stillActive: string[] } | { error: 'unknown' | 'remote' }> {
+    async banPerson(userId: string, wholeDomain: boolean, opts: { feeds?: boolean } = {}): Promise<{ removedSignUps: number; stillActive: string[] } | { error: 'unknown' | 'remote' }> {
       const user = await repo.getUser(userId)
       if (!user) return { error: 'unknown' }
@@ -76,5 +81,5 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
       const wasPublic = repo.people.isVisible(user.id)
       const result = repo.people.write(() => {
-        destroyAccount(user)
+        destroyAccount(user, opts)
         const r = email ? service.addBan('email', normalizeEmail(email)) : { removedSignUps: 0, stillActive: [] }
         if (!domain) return r
@@ -206,5 +211,16 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
     },
     instanceStats(v2: boolean) { return repo.instanceStats(v2) },
-    listUsers(cursor: Cursor | undefined, limit: number) { return repo.listUsers(cursor, limit) },
+    listUsers(cursor: Cursor | undefined, limit: number, opts?: { people?: boolean; q?: string }) { return repo.listUsers(cursor, limit, opts) },
+    // Everything the admin Users page shows about one person.
+    personDetail(id: string) {
+      const person = repo.listUsers(undefined, 1, { people: true, id }).items[0]
+      if (!person) return undefined
+      const feeds = repo.sources.accountFeeds(id)
+      const { count, posts } = repo.people.recentPosts(id)
+      return {
+        person, email: repo.people.emailOfPerson(id), postCount: count, posts, held: repo.people.listHeld(id),
+        feedsGone: feeds.gone.length, otherFeeds: feeds.others,
+      }
+    },
     async removeRemoteFeed(handle: string): Promise<{ ok: true } | { error: 'unknown' | 'local' }> {
       const user = await repo.getUserByHandle(normalizeHandle(handle))
@@ -214,5 +230,5 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
       return { ok: true }
     },
-    async deleteLocalAccount(handle: string): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
+    async deleteLocalAccount(handle: string, opts: { feeds?: boolean } = {}): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
       const user = await repo.getUserByHandle(normalizeHandle(handle))
       if (!user) return { error: 'unknown' }
@@ -220,12 +236,12 @@ export function createService(repo: Repository, bus: EventBus, publicUrl: string
       // v2-on: terminal deletion of every post under ONE reset barrier (spec §2.6).
       const wasPublic = repo.people.isVisible(user.id)
-      destroyAccount(user)
+      destroyAccount(user, opts)
       // Peers drop the account's posts too. Never-public people: a ping would hand out their handle.
       if (wasPublic) bus.emitNewPost({ authorId: user.id, handle: user.handle })
       return { ok: true }
     },
-    async deletePerson(userId: string): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
+    async deletePerson(userId: string, opts: { feeds?: boolean } = {}): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
       const user = await repo.getUser(userId)
-      return user ? service.deleteLocalAccount(user.handle) : { error: 'unknown' }
+      return user ? service.deleteLocalAccount(user.handle, opts) : { error: 'unknown' }
     },
     async approvePerson(input: Omit<ApproveInput, 'now' | 'publicUrl'>): Promise<ApproveResult> {
diff --git a/core/src/domain/source-repository.ts b/core/src/domain/source-repository.ts
index 9567ac4..d185185 100644
--- a/core/src/domain/source-repository.ts
+++ b/core/src/domain/source-repository.ts
@@ -2,4 +2,5 @@ import Database from 'better-sqlite3'
 import { createHash } from 'node:crypto'
 import { removeSourceEvidence } from '../logical/tombstones.ts'
+import type { DeleteSourceResult } from '../logical/delete-source.ts'
 import { appendJournal } from '../logical/journal.ts'
 import { approvedInstanceFor } from '../logical/membership.ts'
@@ -68,5 +69,5 @@ export interface SourceAxes {
 //   - quarantine/allow from blocked are refused — the only source-governance
 //     exits from blocked are explicit unblock or purge;
-//   - unblock returns a source to quarantine, never straight to allowed;
+//   - unblock returns a source to allowed in one step (2026-12-28);
 //   - approve needs a non-blocked source and lifts a quarantined candidate to
 //     allowed; reject/revoke stay permitted while blocked (they only end a
@@ -84,5 +85,5 @@ export const SOURCE_TRANSITIONS: Record<SourceTransitionAction, (a: SourceAxes)
   revoke: (a) => (a.federation === 'approved' ? { federation: 'none' } : null),
   block: (a) => (a.governance !== 'blocked' ? { governance: 'blocked' } : null),
-  unblock: (a) => (a.governance === 'blocked' ? { governance: 'quarantined' } : null),
+  unblock: (a) => (a.governance === 'blocked' ? { governance: 'allowed' } : null),
   // Mode is not an axis of this table; the caller-supplied attributionMode is
   // applied (and its subscription effect run) alongside the empty patch.
@@ -94,7 +95,9 @@ export const SOURCE_TRANSITIONS: Record<SourceTransitionAction, (a: SourceAxes)
 export const CATEGORY_OPTIONAL_ACTIONS: ReadonlySet<SourceTransitionAction> = new Set<SourceTransitionAction>(['pause', 'resume'])
 
+export type SourceFilter = 'instance' | 'feed' | 'governance' | 'orphan'
+
 export interface SourceRepository {
   getSource(id: string): Promise<RemoteSource | undefined>
-  listSourceSummaries(cursor: Cursor | undefined, limit: number, filter?: 'governance' | 'orphan', q?: string): Promise<Page<SourceSummary>>
+  listSourceSummaries(cursor: Cursor | undefined, limit: number, filter?: SourceFilter, q?: string): Promise<Page<SourceSummary>>
   // The "Connected instances" widget's read (bug fix, 2026-07): approved
   // federation instances, not legacy markdown-post authorship — the retired
@@ -138,4 +141,8 @@ export interface SourceRepository {
   unsubscribe(input: { command: CommandEnvelope; ownerId: string; sourceId: string; now: string }): Promise<UnsubscribeResult>
 
+  deleteSource(input: { command: CommandEnvelope; sourceId: string; block: boolean; now: string }): Promise<DeleteSourceResult>
+  accountFeeds(userId: string): { gone: string[]; others: { id: string; name: string; followers: number }[] }
+  removeSources(ids: string[], actorId: string, now: string): void
+
   // Task 2 (admin-governance-visibility): the operator override of
   // reapSourceIfOrphaned's guard chain. force can lift the admin_retained and
@@ -277,10 +284,12 @@ export function isDeadSource(tx: Db, sourceId: string): boolean {
 }
 
-export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, now: string = new Date().toISOString()): ReapResult {
-  const { n } = tx.prepare(`SELECT COUNT(*) AS n FROM source_subscriptions_v2 WHERE source_id = ?`).get(sourceId) as { n: number }
-  if (n > 0) return { kind: 'refused', reason: 'has_subscribers' }
+// Why the automatic cleanup would keep this source, or null when it would remove it.
+// `leavingOwnerId` asks as if that person had already unsubscribed.
+export function reapRefusal(tx: Db, sourceId: string, leavingOwnerId = '', force = false): (ReapResult & { kind: 'refused' })['reason'] | null {
+  const { n } = tx.prepare(`SELECT COUNT(*) AS n FROM source_subscriptions_v2 WHERE source_id = ? AND owner_id <> ?`).get(sourceId, leavingOwnerId) as { n: number }
+  if (n > 0) return 'has_subscribers'
   const source = tx.prepare(`SELECT governance, admin_retained, canonical_url, provenance FROM remote_sources_v2 WHERE id = ?`).get(sourceId) as { governance: SourceGovernance; admin_retained: 0 | 1; canonical_url: string; provenance: string } | undefined
-  if (!source || source.governance !== 'allowed') return { kind: 'refused', reason: 'not_allowed' }
-  if (tx.prepare(`SELECT 1 FROM federation_relationships_v2 WHERE source_id = ?`).get(sourceId)) return { kind: 'refused', reason: 'federated' }
+  if (!source || source.governance !== 'allowed') return 'not_allowed'
+  if (tx.prepare(`SELECT 1 FROM federation_relationships_v2 WHERE source_id = ?`).get(sourceId)) return 'federated'
   // Instance-membership retention guard (2026-08-06 design rev 2): a member's
   // verified_origin claim churns far more often than its membership does, so
@@ -292,9 +301,9 @@ export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, n
   // decision, which a broken feed does not undo).
   const dead = isDeadSource(tx, sourceId)
-  if (!opts.force && !dead && source.provenance === 'origin_verification' && approvedInstanceFor(tx, source.canonical_url) !== null) {
-    return { kind: 'refused', reason: 'instance_member' }
+  if (!force && !dead && source.provenance === 'origin_verification' && approvedInstanceFor(tx, source.canonical_url) !== null) {
+    return 'instance_member'
   }
-  if (!opts.force && source.admin_retained !== 0) return { kind: 'refused', reason: 'admin_retained' }
-  if (!opts.force && tx.prepare(`SELECT 1 FROM source_audit_v2 WHERE source_id = ? LIMIT 1`).get(sourceId)) return { kind: 'refused', reason: 'audit_history' }
+  if (!force && source.admin_retained !== 0) return 'admin_retained'
+  if (!force && tx.prepare(`SELECT 1 FROM source_audit_v2 WHERE source_id = ? LIMIT 1`).get(sourceId)) return 'audit_history'
   // Verification-evidence retention guard (spec §2.4/§7): a source whose
   // deliveries are CURRENT verification evidence for any logical item — i.e. they
@@ -302,5 +311,11 @@ export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, n
   // explicitly set (this is the one guard force CAN lift, but never silently).
   const hasVerifiedOrigin = tx.prepare(`SELECT 1 FROM publisher_claims_v2 WHERE source_id = ? AND evidence_level = 'verified_origin' LIMIT 1`).get(sourceId)
-  if (hasVerifiedOrigin && !opts.force && !dead) return { kind: 'refused', reason: 'verified_origin_evidence' }
+  if (hasVerifiedOrigin && !force && !dead) return 'verified_origin_evidence'
+  return null
+}
+
+export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, now: string = new Date().toISOString()): ReapResult {
+  const reason = reapRefusal(tx, sourceId, '', opts.force)
+  if (reason) return { kind: 'refused', reason }
   // Evidence-aware cleanup: remove the source's evidence under the shared step-4
   // rules and delete the source row. NO block tombstone; ONE reset iff an ordinary
diff --git a/core/src/domain/types.ts b/core/src/domain/types.ts
index b42a8e5..7b78240 100644
--- a/core/src/domain/types.ts
+++ b/core/src/domain/types.ts
@@ -145,6 +145,12 @@ export interface OwnerFollowingView {
   sourceSubscriptions: OwnerSourceFollow[]
 }
+export interface ListedUser { id: string; handle: string; displayName: string; kind: 'local' | 'remote'; emailVerified: boolean | null; createdAt: string; feedUrl: string | null; isGuest: boolean; isWaiting: boolean; banDomain: string | null }
 export interface Page<T> { items: T[]; nextCursor: string | null }
+export type SourceStatus = 'blocked' | 'pending' | 'quarantined' | 'paused' | 'revoked' | 'active'
 export interface SourceSummary {
+  group: 'instance' | 'author' | 'feed'
+  status: SourceStatus
+  name: string // latest known publisher name of a feed, else its host
+  lastFetchedAt: string | null
   source: RemoteSource
   federationStatus: 'none' | FederationStatus
@@ -162,4 +168,6 @@ export interface PushSummary {
 }
 export interface SourceDetail extends SourceSummary {
+  // What Delete would take; null when it is refused (author of a connected instance).
+  deletePreview: { posts: number; followers: number; authors: number; keptAuthors: number } | null
   latestAudit: SourceAuditEvent | null
   pushExpiresAt: string | null
diff --git a/core/src/logical/acquisition.ts b/core/src/logical/acquisition.ts
index 4145f4e..71e1f38 100644
--- a/core/src/logical/acquisition.ts
+++ b/core/src/logical/acquisition.ts
@@ -556,6 +556,8 @@ export function failAcquisition(tx: WriteTx, input: { runId: string; sourceId: s
   // parse failure still records its finding — while committing NO aliases,
   // observations, jobs, or validators.
-  if (input.redirects?.length) insertRedirects(tx, input.runId, input.redirects)
-  if (input.findings?.length) insertFindings(tx, input.runId, input.findings, input.now)
+  // The run is gone when its source was deleted during the fetch.
+  const runExists = tx.prepare(`SELECT 1 FROM acquisition_runs_v2 WHERE id = ?`).get(input.runId) !== undefined
+  if (runExists && input.redirects?.length) insertRedirects(tx, input.runId, input.redirects)
+  if (runExists && input.findings?.length) insertFindings(tx, input.runId, input.findings, input.now)
   markTerminal(tx, { runId: input.runId, now: input.now, outcome: input.outcome, counters: ZERO_COUNTERS, failureCategory: input.category, diagnostic: input.diagnostic, committedAt: null, pushCapabilityJson: null })
   return { runId: input.runId, sourceId: input.sourceId, status: 'terminal', outcome: input.outcome }
diff --git a/core/src/logical/delete-source.ts b/core/src/logical/delete-source.ts
new file mode 100644
index 0000000..66c2d14
--- /dev/null
+++ b/core/src/logical/delete-source.ts
@@ -0,0 +1,73 @@
+import type { ReadTx, WriteTx } from './database.ts'
+import { approvedInstanceFor, instancePrefix, instanceSql, memberRows, prefixUpperBound, sourceGroup } from './membership.ts'
+import { removeSourceEvidence, writePurgeTombstone } from './tombstones.ts'
+
+export interface DeleteCounts { posts: number; followers: number; authors: number; keptAuthors: number }
+export type DeleteSourceResult =
+  | ({ kind: 'deleted'; canonicalUrl: string; blocked: boolean } & DeleteCounts)
+  | { kind: 'unknown' | 'connected_author' | 'conflict' }
+
+interface Target { id: string; canonical_url: string }
+
+// What a delete takes with it, sub-feeds first. An instance takes its author feeds,
+// except those someone here follows (unless blocking), and none at all while another
+// instance on the same host still accounts for them.
+function targetsOf(tx: ReadTx, source: Target, block: boolean): { remove: Target[]; keptAuthors: number } {
+  if (sourceGroup(tx, source.id) !== 'instance') return { remove: [source], keptAuthors: 0 }
+  const prefix = instancePrefix(source.canonical_url)
+  const shared = prefix !== null && tx.prepare(
+    `SELECT 1 FROM remote_sources_v2 s WHERE s.id <> ? AND s.canonical_url >= ? AND s.canonical_url < ? AND ${instanceSql('s')} LIMIT 1`,
+  ).get(source.id, prefix, prefixUpperBound(prefix)) !== undefined
+  if (shared) return { remove: [source], keptAuthors: 0 }
+  const followed = tx.prepare(`SELECT 1 FROM source_subscriptions_v2 WHERE source_id = ? LIMIT 1`)
+  const authors = memberRows(tx, source)
+  const going = block ? authors : authors.filter((a) => followed.get(a.id) === undefined)
+  return { remove: [...going, source], keptAuthors: authors.length - going.length }
+}
+
+function countsOf(tx: ReadTx, targets: { remove: Target[]; keptAuthors: number }): DeleteCounts {
+  const ids = JSON.stringify(targets.remove.map((t) => t.id))
+  // A post also delivered by a source that stays is not lost, so it is not counted.
+  const posts = tx.prepare(
+    `SELECT COUNT(DISTINCT li.id) FROM deliveries_v2 d
+     JOIN logical_identity_keys_v2 ik ON ik.kind = 'delivery' AND ik.key = d.id
+     JOIN logical_items_v2 li ON li.id = ik.logical_item_id AND li.origin = 'remote'
+     WHERE d.source_id IN (SELECT value FROM json_each(?))
+       AND NOT EXISTS (SELECT 1 FROM logical_identity_keys_v2 k2 JOIN deliveries_v2 d2 ON d2.id = k2.key
+                       WHERE k2.kind = 'delivery' AND k2.logical_item_id = li.id AND d2.source_id NOT IN (SELECT value FROM json_each(?)))`,
+  ).pluck().get(ids, ids) as number
+  const followers = tx.prepare(
+    `SELECT COUNT(DISTINCT owner_id) FROM source_subscriptions_v2 WHERE source_id IN (SELECT value FROM json_each(?))`,
+  ).pluck().get(ids) as number
+  return { posts, followers, authors: targets.remove.length - 1, keptAuthors: targets.keptAuthors }
+}
+
+const load = (tx: ReadTx, id: string) =>
+  tx.prepare(`SELECT id, canonical_url FROM remote_sources_v2 WHERE id = ?`).get(id) as Target | undefined
+
+// The author feed of a CONNECTED instance: its posts also arrive through the instance,
+// so deleting it hides nothing and verification would create it again.
+export function isConnectedAuthor(tx: ReadTx, source: Target): boolean {
+  return sourceGroup(tx, source.id) === 'author' && approvedInstanceFor(tx, source.canonical_url) !== null
+}
+
+export function previewDelete(tx: ReadTx, id: string): DeleteCounts | null {
+  const source = load(tx, id)
+  return source && !isConnectedAuthor(tx, source) ? countsOf(tx, targetsOf(tx, source, false)) : null
+}
+
+// Runs inside the caller's transaction and writes no journal effect: one caller
+// deletes a single source, another a whole account's feeds.
+export function deleteSource(tx: WriteTx, input: { sourceId: string; block: boolean; actorId: string; now: string }): DeleteSourceResult {
+  const source = load(tx, input.sourceId)
+  if (!source) return { kind: 'unknown' }
+  if (isConnectedAuthor(tx, source)) return { kind: 'connected_author' }
+  const targets = targetsOf(tx, source, input.block)
+  const counts = countsOf(tx, targets)
+  for (const t of targets.remove) {
+    // Before the removal: it copies the aliases, which go with the source row.
+    if (input.block) writePurgeTombstone(tx, { sourceId: t.id, canonicalUrl: t.canonical_url, category: 'operator_policy', note: null, actorId: input.actorId, now: input.now })
+    removeSourceEvidence(tx, { sourceId: t.id, now: input.now })
+  }
+  return { kind: 'deleted', canonicalUrl: source.canonical_url, blocked: input.block, ...counts }
+}
diff --git a/core/src/logical/membership.ts b/core/src/logical/membership.ts
index 55307d3..81174f8 100644
--- a/core/src/logical/membership.ts
+++ b/core/src/logical/membership.ts
@@ -19,4 +19,33 @@ export function prefixUpperBound(prefix: string): string {
 }
 
+// The admin pages sort every source into exactly one group, first match wins:
+// instance, author feed, feed. Unlike approvedInstanceFor below, a REVOKED instance
+// still counts here: it must stay listed with its authors. That is why this is separate
+// from the approved-only functions, which drive polling, cleanup and new author feeds.
+export const instanceSql = (s: string): string =>
+  `(${s}.provenance = 'admin_federation'
+    OR EXISTS (SELECT 1 FROM federation_relationships_v2 f WHERE f.source_id = ${s}.id)
+    OR EXISTS (SELECT 1 FROM source_audit_v2 a WHERE a.source_id = ${s}.id AND a.action = 'revoke'))`
+
+export type SourceGroup = 'instance' | 'author' | 'feed'
+
+// True for the author feeds of any instance, as SQL over the alias `s`.
+export function authorFeedSql(raw: Db, s: string): { sql: string; params: string[] } {
+  const urls = raw.prepare(`SELECT i.canonical_url FROM remote_sources_v2 i WHERE ${instanceSql('i')}`).pluck().all() as string[]
+  const prefixes = [...new Set(urls.map(instancePrefix).filter((p): p is string => p !== null))]
+  if (prefixes.length === 0) return { sql: '0', params: [] }
+  return {
+    sql: `(${s}.provenance = 'origin_verification' AND NOT ${instanceSql(s)}
+      AND (${prefixes.map(() => `(${s}.canonical_url >= ? AND ${s}.canonical_url < ?)`).join(' OR ')}))`,
+    params: prefixes.flatMap((p) => [p, prefixUpperBound(p)]),
+  }
+}
+
+export function sourceGroup(raw: Db, id: string): SourceGroup {
+  if (raw.prepare(`SELECT 1 FROM remote_sources_v2 s WHERE s.id = ? AND ${instanceSql('s')}`).get(id)) return 'instance'
+  const author = authorFeedSql(raw, 's')
+  return raw.prepare(`SELECT 1 FROM remote_sources_v2 s WHERE s.id = ? AND ${author.sql}`).get(id, ...author.params) ? 'author' : 'feed'
+}
+
 export interface ApprovedInstance { id: string; canonicalUrl: string; governance: string; createdAt: string }
 
@@ -76,24 +105,20 @@ export function approvedInstancePrefixes(raw: Db, opts: { activeOnly?: boolean }
 // no new bound parameter, so no call site's argument list changes.
 export const MEMBER_RANGE_SQL = `canonical_url >= ? AND canonical_url < ? AND provenance = 'origin_verification' AND id != ?
-  AND NOT EXISTS (SELECT 1 FROM federation_relationships_v2 f WHERE f.source_id = remote_sources_v2.id AND f.status = 'approved')`
+  AND NOT ${instanceSql('remote_sources_v2')}`
 
-export function memberRows(raw: Db, instance: { id: string; canonical_url: string }): { id: string; governance: string; operation: string; overridden: 0 | 1 }[] {
+export function memberRows(raw: Db, instance: { id: string; canonical_url: string }): { id: string; canonical_url: string; governance: string; operation: string; overridden: 0 | 1 }[] {
   const prefix = instancePrefix(instance.canonical_url)
   if (!prefix) return []
   return raw.prepare(
-    `SELECT id, governance, operation, overridden FROM remote_sources_v2 WHERE ${MEMBER_RANGE_SQL} ORDER BY canonical_url ASC`,
-  ).all(prefix, prefixUpperBound(prefix), instance.id) as { id: string; governance: string; operation: string; overridden: 0 | 1 }[]
-}
-
-function isApprovedFederatedInstance(raw: Db, instanceId: string): boolean {
-  return !!raw.prepare(`SELECT 1 FROM federation_relationships_v2 WHERE source_id = ? AND status = 'approved'`).get(instanceId)
+    `SELECT id, canonical_url, governance, operation, overridden FROM remote_sources_v2 WHERE ${MEMBER_RANGE_SQL} ORDER BY canonical_url ASC`,
+  ).all(prefix, prefixUpperBound(prefix), instance.id) as { id: string; canonical_url: string; governance: string; operation: string; overridden: 0 | 1 }[]
 }
 
-// F2: admin reads of an id's members are gated on that id CURRENTLY holding
-// an approved federation relationship — an arbitrary/non-instance/no-longer-
-// federated id returns an empty page/counts, never a 404 (same posture as
-// the sibling :id/subscriptions and :id/audit reads).
+// F2: admin reads of an id's members are gated on that id being an instance
+// (instanceSql, so a revoked one still lists its authors). Any other id returns an
+// empty page/counts, never a 404 (same posture as the sibling :id/subscriptions and
+// :id/audit reads).
 export function memberRowsPage(raw: Db, instance: { id: string; canonical_url: string }, cursor: Cursor | undefined, limit: number): { rows: RemoteSourceV2Row[]; nextCursor: string | null } {
-  if (!isApprovedFederatedInstance(raw, instance.id)) return { rows: [], nextCursor: null }
+  if (sourceGroup(raw, instance.id) !== 'instance') return { rows: [], nextCursor: null }
   const prefix = instancePrefix(instance.canonical_url)
   if (!prefix) return { rows: [], nextCursor: null }
@@ -116,5 +141,5 @@ export function memberRowsPage(raw: Db, instance: { id: string; canonical_url: s
 
 export function memberCounts(raw: Db, instance: { id: string; canonical_url: string }): { members: number; overridden: number } {
-  if (!isApprovedFederatedInstance(raw, instance.id)) return { members: 0, overridden: 0 }
+  if (sourceGroup(raw, instance.id) !== 'instance') return { members: 0, overridden: 0 }
   const prefix = instancePrefix(instance.canonical_url)
   if (!prefix) return { members: 0, overridden: 0 }
diff --git a/core/src/logical/store.ts b/core/src/logical/store.ts
index f0551ca..0aadba0 100644
--- a/core/src/logical/store.ts
+++ b/core/src/logical/store.ts
@@ -606,5 +606,14 @@ export function createLogicalStore(db: DatabaseContext) {
         const last = page[page.length - 1]
         const nextCursor = rows.length > lim && last ? encodeCursor(1, [last.timeline_sort_at, last.id]) : null
-        const items: AdminSourceItemRow[] = page.map((r) => ({ logicalItemId: r.id, state: adminItemState(tx, r), timelineSortAt: r.timeline_sort_at, hiddenAt: r.hidden_at }))
+        // From this source's own stored version, not the projection: the admin has to see
+        // what a blocked or quarantined source says before judging it.
+        const material = tx.prepare(
+          `SELECT v.canonical_material FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN observation_versions_v2 v ON v.delivery_id = d.id
+           WHERE ik.kind = 'delivery' AND ik.logical_item_id = ? AND d.source_id = ? ORDER BY v.last_seen_at DESC LIMIT 1`).pluck()
+        const items: AdminSourceItemRow[] = page.map((r) => {
+          const stored = material.get(r.id, sourceId) as Buffer | undefined
+          const m = (stored ? JSON.parse(stored.toString('utf8')) : {}) as { title?: string | null; content?: string | null }
+          return { logicalItemId: r.id, state: adminItemState(tx, r), timelineSortAt: r.timeline_sort_at, hiddenAt: r.hidden_at, title: m.title ?? null, excerpt: (m.content ?? '').slice(0, 500) }
+        })
         // TRUE conflict count across ALL the source's items (not just this page) —
         // Task 9's source-detail page reads it (AdminSourceAcquisitionSummary never
@@ -706,4 +715,6 @@ export function createLogicalStore(db: DatabaseContext) {
       const opFailure = outcome === 'operational_failure'
       db.write((tx) => {
+        // Deleted while its fetch was running: there is nothing left to record against.
+        if (!tx.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(sourceId)) return
         const existing = tx.prepare(`SELECT source_id FROM source_health_v2 WHERE source_id = ?`).get(sourceId)
         if (!existing) {
diff --git a/core/src/logical/tombstones.ts b/core/src/logical/tombstones.ts
index a3baf9d..ac402bb 100644
--- a/core/src/logical/tombstones.ts
+++ b/core/src/logical/tombstones.ts
@@ -74,12 +74,13 @@ export function writePurgeTombstone(
   input: { sourceId: string; canonicalUrl: string; category: AuditCategory; note: string | null; actorId: string | null; now: string },
 ): string {
-  const id = randomUUID()
-  tx.prepare(
+  // An address can already be on record: a fetch in flight can add an alias late.
+  const id = tx.prepare(
     `INSERT INTO blocked_source_tombstones_v2 (id, canonical_url, action, category, actor_id, note, created_at, updated_at)
-     VALUES (?, ?, 'purge', ?, ?, ?, ?, ?)`,
-  ).run(id, input.canonicalUrl, input.category, input.actorId, input.note, input.now, input.now)
+     VALUES (?, ?, 'purge', ?, ?, ?, ?, ?)
+     ON CONFLICT (canonical_url) DO UPDATE SET updated_at = excluded.updated_at RETURNING id`,
+  ).pluck().get(randomUUID(), input.canonicalUrl, input.category, input.actorId, input.note, input.now, input.now) as string
   const aliases = tx.prepare(`SELECT url FROM source_aliases_v2 WHERE source_id = ?`).all(input.sourceId) as { url: string }[]
   for (const a of aliases) {
-    tx.prepare(`INSERT INTO tombstone_aliases_v2 (url, tombstone_id, created_at) VALUES (?, ?, ?)`).run(a.url, id, input.now)
+    tx.prepare(`INSERT INTO tombstone_aliases_v2 (url, tombstone_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(a.url, id, input.now)
   }
   return id
diff --git a/core/src/logical/types.ts b/core/src/logical/types.ts
index 2e39329..1fb6f42 100644
--- a/core/src/logical/types.ts
+++ b/core/src/logical/types.ts
@@ -365,4 +365,6 @@ export interface AdminSourceItemRow {
   timelineSortAt: string
   hiddenAt: string | null
+  title: string | null
+  excerpt: string // raw feed content, cut; the web strips the markup
 }
 export interface TombstoneView {
diff --git a/core/src/logical/verification.ts b/core/src/logical/verification.ts
index 6608d29..270fe5b 100644
--- a/core/src/logical/verification.ts
+++ b/core/src/logical/verification.ts
@@ -252,4 +252,8 @@ export function resolveVerificationBatch(tx: WriteTx, input: ResolveVerification
   }
 
+  // The fetch checks the block list per hop, but a reused response never fetches and a
+  // running one is past its check. Matching nothing settles the checks normally.
+  const parsedItems = isTombstoned(tx, batchKey) ? [] : outcome.parsedItems
+
   const checks = tx.prepare(`SELECT id, logical_item_id, source_id FROM verification_checks_v2 WHERE batch_key = ? AND state IN ('pending', 'unverified')`).all(batchKey) as { id: string; logical_item_id: string; source_id: string }[]
   let anyVerified = false
@@ -258,5 +262,5 @@ export function resolveVerificationBatch(tx: WriteTx, input: ResolveVerification
 
   for (const check of checks) {
-    const match = matchContainment(tx, check.logical_item_id, outcome.parsedItems)
+    const match = matchContainment(tx, check.logical_item_id, parsedItems)
     if (!match) {
       tx.prepare(`UPDATE verification_checks_v2 SET state = 'unverified', resolved_at = ? WHERE id = ?`).run(now, check.id)
diff --git a/core/src/storage/people-sqlite.ts b/core/src/storage/people-sqlite.ts
index ce87ec8..f74b9de 100644
--- a/core/src/storage/people-sqlite.ts
+++ b/core/src/storage/people-sqlite.ts
@@ -151,4 +151,13 @@ export class SqlitePeople {
   }
 
+  recentPosts(userId: string): { count: number; posts: { id: string; content: string; createdAt: string }[] } {
+    return {
+      count: this.raw.prepare(`SELECT count(*) FROM posts WHERE author_id = ? AND source = 'local'`).pluck().get(userId) as number,
+      posts: this.raw.prepare(
+        `SELECT id, substr(content, 1, 500) AS content, published_at AS createdAt FROM posts WHERE author_id = ? AND source = 'local' ORDER BY published_at DESC, id DESC LIMIT 20`,
+      ).all(userId) as { id: string; content: string; createdAt: string }[],
+    }
+  }
+
   // null for a guest, who has only a placeholder address.
   emailOfPerson(userId: string): string | null {
diff --git a/core/src/storage/source-sqlite.ts b/core/src/storage/source-sqlite.ts
index d984ec8..da49e72 100644
--- a/core/src/storage/source-sqlite.ts
+++ b/core/src/storage/source-sqlite.ts
@@ -2,10 +2,11 @@ import type Database from 'better-sqlite3'
 import { randomUUID, createHash } from 'node:crypto'
 import type { User, PushProtocol } from '../domain/types.ts'
-import type { RemoteSource, SourceSubscription, SourceAuditEvent, Page, SourceSummary, SourceDetail, PushSummary, FederationStatus, OwnerSourceFollow, PublicLocalFollow, PublicSourceFollow, PublicFollowingEntry, OwnerFollowingView, CommandEnvelope, AttributionMode, AuditCategory, FederationRelationship, SourceTransitionResult, SourceSubscriptionState, SourceGovernance, SourceOperation } from '../domain/types.ts'
-import type { SourceRepository, Cursor, SubscribeResult, ImportSourcesResult, UnsubscribeResult, EstablishFederationResult, SourceTransitionAction, SourceAxes, ReapCommandResult } from '../domain/source-repository.ts'
-import { clampLimit, splitPage, checkCommand, storeCommand, reapSourceIfOrphaned, reapSource as reapSourceFn, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../domain/source-repository.ts'
+import type { RemoteSource, SourceSubscription, SourceAuditEvent, Page, SourceSummary, SourceStatus, SourceDetail, PushSummary, FederationStatus, OwnerSourceFollow, PublicLocalFollow, PublicSourceFollow, PublicFollowingEntry, OwnerFollowingView, CommandEnvelope, AttributionMode, AuditCategory, FederationRelationship, SourceTransitionResult, SourceSubscriptionState, SourceGovernance, SourceOperation } from '../domain/types.ts'
+import type { SourceFilter, SourceRepository, Cursor, SubscribeResult, ImportSourcesResult, UnsubscribeResult, EstablishFederationResult, SourceTransitionAction, SourceAxes, ReapCommandResult } from '../domain/source-repository.ts'
+import { clampLimit, splitPage, checkCommand, storeCommand, reapSourceIfOrphaned, reapRefusal, reapSource as reapSourceFn, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../domain/source-repository.ts'
 import { appendJournal } from '../logical/journal.ts'
 import { scheduleFanout } from '../logical/fanout.ts'
-import { memberRows, memberRowsPage, memberCounts, approvedInstanceFor, approvedInstancePrefixes, prefixUpperBound } from '../logical/membership.ts'
+import { memberRows, memberRowsPage, memberCounts, approvedInstanceFor, approvedInstancePrefixes, prefixUpperBound, instanceSql, authorFeedSql, sourceGroup } from '../logical/membership.ts'
+import { deleteSource, previewDelete, type DeleteSourceResult } from '../logical/delete-source.ts'
 import { personVisibleSql } from './person-visible.ts'
 
@@ -53,5 +54,7 @@ function cascadeInstanceAction(raw: Database.Database, instance: { id: string; c
   for (const m of memberRows(raw, instance)) {
     if (!absolute && m.overridden === 1) continue
-    const patch = SOURCE_TRANSITIONS[effective]({ operation: m.operation as SourceOperation, governance: m.governance as SourceGovernance, federation: 'none' })
+    let patch = SOURCE_TRANSITIONS[effective]({ operation: m.operation as SourceOperation, governance: m.governance as SourceGovernance, federation: 'none' })
+    // An author the admin had judged individually must not reappear with the instance.
+    if (patch && effective === 'unblock' && m.overridden === 1) patch = { governance: 'quarantined' }
     if (!patch || patch.governance === undefined || patch.governance === m.governance) continue
     raw.prepare(`UPDATE remote_sources_v2 SET governance = ? WHERE id = ?`).run(patch.governance, m.id)
@@ -199,5 +202,5 @@ export class SqliteSourceRepository implements SourceRepository {
   }
 
-  async listSourceSummaries(cursor: Cursor | undefined, limit: number, filter?: 'governance' | 'orphan', q?: string): Promise<Page<SourceSummary>> {
+  async listSourceSummaries(cursor: Cursor | undefined, limit: number, filter?: SourceFilter, q?: string): Promise<Page<SourceSummary>> {
     const lim = clampLimit(limit)
     // 'governance' narrows to the administratively load-bearing rows — any
@@ -227,10 +230,14 @@ export class SqliteSourceRepository implements SourceRepository {
     // (admin_retained/audit_history/verified_origin) are rare individual
     // exceptions, while membership is systematic and arrives in dozens.
-    const memberEx = filter === 'orphan' ? this.memberExclusionClause() : { sql: '', params: [] as string[] }
+    const author = filter === 'feed' ? authorFeedSql(this.raw, 'remote_sources_v2') : null
+    const memberEx = filter === 'orphan' ? this.memberExclusionClause()
+      : filter === 'instance' ? { sql: ` AND ${instanceSql('remote_sources_v2')}`, params: [] as string[] }
+        : author ? { sql: ` AND NOT ${instanceSql('remote_sources_v2')} AND NOT ${author.sql}`, params: author.params }
+          : { sql: '', params: [] as string[] }
     // Escape LIKE's own wildcards in the user's literal search text — otherwise
     // a search for e.g. '%' or '_' matches far more than the substring typed.
     const qEscaped = q?.replace(/[\\%_]/g, (m) => `\\${m}`)
-    const qClause = q ? ` AND canonical_url LIKE '%'||?||'%' ESCAPE '\\'` : ''
-    const qParams = q ? [qEscaped] : []
+    const qClause = q ? ` AND (canonical_url LIKE '%'||?||'%' ESCAPE '\\' OR EXISTS (SELECT 1 FROM publisher_names_v2 n WHERE n.source_id = remote_sources_v2.id AND n.normalized_name LIKE '%'||?||'%' ESCAPE '\\'))` : ''
+    const qParams = q ? [qEscaped, qEscaped] : []
     const rows = (cursor
       ? this.raw.prepare(
@@ -241,19 +248,34 @@ export class SqliteSourceRepository implements SourceRepository {
     ) as RemoteSourceV2Row[]
     const { page, nextCursor } = splitPage(rows, lim)
-    const items: SourceSummary[] = page.map((r) => {
-      const source = rowToRemoteSourceV2(r)
-      const isOrphan = filter === 'orphan'
-      return {
-        source,
-        federationStatus: this.federationStatusFor(source.id),
-        subscriptionCounts: this.subscriptionCountsFor(source.id),
-        push: this.pushFor(source.id).push,
-        retention: isOrphan ? this.retentionFor(source.id) : null,
-        addedBy: this.addedByFor(source.id),
-      }
-    })
+    const items = page.map((r) => this.summaryOf(r, filter === 'orphan'))
     return { items, nextCursor }
   }
 
+  // ponytail: a handful of small indexed lookups per listed source (pages are clamped
+  // to 100); fold into the list query only if a page read ever shows up in a profile.
+  private summaryOf(r: RemoteSourceV2Row, withRetention: boolean): SourceSummary {
+    const source = rowToRemoteSourceV2(r)
+    const federationStatus = this.federationStatusFor(r.id)
+    const group = sourceGroup(this.raw, r.id)
+    const status: SourceStatus =
+      r.governance === 'blocked' ? 'blocked'
+        : federationStatus === 'pending' ? 'pending'
+          : r.governance === 'quarantined' ? 'quarantined'
+            : r.operation === 'paused' ? 'paused'
+              : group === 'instance' && federationStatus === 'none' ? 'revoked' : 'active'
+    const name = group === 'instance' ? undefined : this.raw.prepare(
+      `SELECT normalized_name FROM publisher_names_v2 WHERE source_id = ? AND normalized_name IS NOT NULL ORDER BY first_seen_at DESC LIMIT 1`,
+    ).pluck().get(r.id) as string | undefined
+    return {
+      source, group, status, federationStatus,
+      name: name ?? sourceDisplayName(r.canonical_url),
+      lastFetchedAt: (this.raw.prepare(`SELECT last_success_at FROM source_health_v2 WHERE source_id = ?`).pluck().get(r.id) as string | null | undefined) ?? null,
+      subscriptionCounts: this.subscriptionCountsFor(r.id),
+      push: this.pushFor(r.id).push,
+      retention: withRetention ? this.retentionFor(r.id) : null,
+      addedBy: this.addedByFor(r.id),
+    }
+  }
+
   // The v2 "Connected instances" read: approved federation instances only —
   // legacy markdown-webfeed authorship (the retired listTextcastingPeers)
@@ -285,10 +307,7 @@ export class SqliteSourceRepository implements SourceRepository {
     ).get(id) as SourceAuditV2Row | undefined
     return {
-      source: rowToRemoteSourceV2(row),
-      federationStatus: this.federationStatusFor(id),
-      subscriptionCounts: this.subscriptionCountsFor(id),
+      ...this.summaryOf(row, true),
+      deletePreview: previewDelete(this.raw, id),
       latestAudit: auditRow ? rowToSourceAuditV2(auditRow) : null,
-      retention: this.retentionFor(id),
-      addedBy: this.addedByFor(id),
       ...this.pushFor(id),
     }
@@ -369,5 +388,5 @@ export class SqliteSourceRepository implements SourceRepository {
       `SELECT u.handle AS handle, u.display_name AS displayName
        FROM source_subscriptions_v2 s JOIN users u ON u.id = s.owner_id
-       WHERE s.source_id = ? ORDER BY s.created_at ASC LIMIT 3`,
+       WHERE s.source_id = ? ORDER BY s.created_at ASC, s.rowid ASC LIMIT 3`,
     ).all(sourceId) as { handle: string; displayName: string }[]
     return rows
@@ -421,16 +440,5 @@ export class SqliteSourceRepository implements SourceRepository {
     if (!instRow) return { items: [], nextCursor: null }
     const { rows, nextCursor } = memberRowsPage(this.raw, instRow, cursor, limit)
-    const items: SourceSummary[] = rows.map((r) => {
-      const source = rowToRemoteSourceV2(r)
-      return {
-        source,
-        federationStatus: this.federationStatusFor(source.id),
-        subscriptionCounts: this.subscriptionCountsFor(source.id),
-        push: this.pushFor(source.id).push,
-        retention: this.retentionFor(source.id),
-        addedBy: this.addedByFor(source.id),
-      }
-    })
-    return { items, nextCursor }
+    return { items: rows.map((r) => this.summaryOf(r, true)), nextCursor }
   }
 
@@ -719,4 +727,44 @@ export class SqliteSourceRepository implements SourceRepository {
   }
 
+  // The feeds deleting this account would touch. `gone`: the account deletion removes
+  // them by itself, by the cleanup's own rules. `others`: further Feeds-page sources they
+  // added (longest-standing follower, like addedByFor), whoever else follows them.
+  accountFeeds(userId: string): { gone: string[]; others: { id: string; name: string; followers: number }[] } {
+    const followed = this.raw.prepare(`SELECT source_id FROM source_subscriptions_v2 WHERE owner_id = ? ORDER BY created_at DESC, id`).pluck().all(userId) as string[]
+    const gone = followed.filter((id) => reapRefusal(this.raw, id, userId) === null)
+    const firstFollower = this.raw.prepare(`SELECT owner_id FROM source_subscriptions_v2 WHERE source_id = ? ORDER BY created_at, rowid LIMIT 1`).pluck()
+    const row = this.raw.prepare(`SELECT * FROM remote_sources_v2 WHERE id = ?`)
+    const others = followed
+      .filter((id) => !gone.includes(id) && firstFollower.get(id) === userId && sourceGroup(this.raw, id) === 'feed')
+      .map((id) => {
+        const s = this.summaryOf(row.get(id) as RemoteSourceV2Row, false)
+        return { id, name: s.name, followers: s.subscriptionCounts.active + s.subscriptionCounts.pending + s.subscriptionCounts.pendingReview }
+      })
+    return { gone, others }
+  }
+
+  // Joins the caller's transaction (service.ts, with the account's own deletion).
+  removeSources(ids: string[], actorId: string, now: string): void {
+    let removed = false
+    for (const id of ids) removed = deleteSource(this.raw, { sourceId: id, block: false, actorId, now }).kind === 'deleted' || removed
+    if (removed) journalPolicyReset(this.raw, now)
+  }
+
+  // Delete from any state (spec 2026-12-28-admin-instances-feeds-users §3). The ledger
+  // row is all that remains, so the result carries the address and the counts.
+  async deleteSource(input: { command: CommandEnvelope; sourceId: string; block: boolean; now: string }): Promise<DeleteSourceResult> {
+    const raw = this.raw
+    return raw.transaction(() => {
+      const check = checkCommand<DeleteSourceResult>(raw, input.command)
+      if (check.kind === 'replay') return check.result
+      if (check.kind === 'conflict') return { kind: 'conflict' as const }
+      const result = deleteSource(raw, { sourceId: input.sourceId, block: input.block, actorId: input.command.actorId, now: input.now })
+      if (result.kind !== 'deleted') return result // nothing written, so a retry re-evaluates
+      journalPolicyReset(raw, input.now)
+      storeCommand(raw, input.command, result, input.now)
+      return result
+    }).immediate()
+  }
+
   // Task 2 (admin-governance-visibility): the operator override of
   // reapSourceIfOrphaned. Same ledger-backed BEGIN IMMEDIATE shape as every
@@ -859,5 +907,5 @@ export class SqliteSourceRepository implements SourceRepository {
       // says 0. Reflect the flip in the same response, not just the database.
       const updated: RemoteSourceV2Row = { ...row, operation, governance, attribution_mode: attributionMode, overridden: overriddenFlip ? 1 : row.overridden }
-      if (input.action === 'allow' || input.action === 'approve') activatePendingSubscriptions(raw, updated)
+      if (input.action === 'allow' || input.action === 'approve' || input.action === 'unblock') activatePendingSubscriptions(raw, updated)
       // Converting to aggregate withdraws every ordinary subscription for review
       // — active and pending alike — in the same transaction as the mode change.
@@ -881,5 +929,8 @@ export class SqliteSourceRepository implements SourceRepository {
       if (governance !== row.governance || input.action === 'approve') {
         const fedNow = patch.federation === 'approved' || (fed?.status === 'approved' && patch.federation === undefined)
-        if (fedNow) {
+        // A revoked or pending instance still governs its authors, unless a connected
+        // one covers the same host.
+        const governs = fedNow || (sourceGroup(raw, row.id) === 'instance' && approvedInstanceFor(raw, row.canonical_url) === null)
+        if (governs) {
           const moved = cascadeInstanceAction(raw, { id: row.id, canonical_url: row.canonical_url }, input.action, input.now)
           if (moved > 0) insertAudit(raw, { sourceId: row.id, command: input.command, actorKind: 'system', action: 'instance_cascade', category: input.category, note: null, result: { moved }, now: input.now })
diff --git a/core/src/storage/sqlite.ts b/core/src/storage/sqlite.ts
index afd3cbf..78f2dd2 100644
--- a/core/src/storage/sqlite.ts
+++ b/core/src/storage/sqlite.ts
@@ -3,5 +3,5 @@ import Database from 'better-sqlite3'
 import { randomUUID } from 'node:crypto'
 import type { Repository, AccountDeleter } from '../domain/repository.ts'
-import type { User, Post, NewLocalUser, NewRemoteUser, Subscription, PushProtocol, FeedType, Page } from '../domain/types.ts'
+import type { ListedUser, User, Post, NewLocalUser, NewRemoteUser, Subscription, PushProtocol, FeedType, Page } from '../domain/types.ts'
 import { HandleTakenError } from '../domain/types.ts'
 import type { Cursor } from '../domain/source-repository.ts'
@@ -242,23 +242,26 @@ export class SqliteRepository implements Repository {
   }
 
-  listUsers(cursor: Cursor | undefined, limit: number): Page<{ handle: string; displayName: string; kind: 'local' | 'remote'; emailVerified: boolean | null; createdAt: string; feedUrl: string | null; id: string; isGuest: boolean; isWaiting: boolean; banDomain: string | null }> {
+  // `people`: local accounts only, for the admin Users page. The key-authed API lists all.
+  listUsers(cursor: Cursor | undefined, limit: number, opts: { people?: boolean; q?: string; id?: string } = {}): Page<ListedUser> {
     const lim = clampLimit(limit)
-    const rows = (cursor
-      ? this.raw.prepare(
-          `SELECT u.id AS id, u.handle AS handle, u.display_name AS displayName, u.kind AS kind,
-                  u.created_at AS created_at, u.feed_url AS feedUrl, au.emailVerified AS emailVerified,
-                  au.isAnonymous AS anon, au.email AS email, ${personVisibleSql('u')} AS visible
-           FROM users u LEFT JOIN user au ON au.id = u.auth_user_id
-           WHERE (u.created_at < ?) OR (u.created_at = ? AND u.id < ?)
-           ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
-        ).all(cursor.createdAt, cursor.createdAt, cursor.id, lim + 1)
-      : this.raw.prepare(
-          `SELECT u.id AS id, u.handle AS handle, u.display_name AS displayName, u.kind AS kind,
-                  u.created_at AS created_at, u.feed_url AS feedUrl, au.emailVerified AS emailVerified,
-                  au.isAnonymous AS anon, au.email AS email, ${personVisibleSql('u')} AS visible
-           FROM users u LEFT JOIN user au ON au.id = u.auth_user_id
-           ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
-        ).all(lim + 1)
-    ) as Array<{ id: string; created_at: string; handle: string; displayName: string; kind: 'local' | 'remote'; feedUrl: string | null; emailVerified: number | null; anon: number | null; email: string | null; visible: number }>
+    const where: string[] = []
+    const params: unknown[] = []
+    if (opts.people) where.push(`u.kind = 'local'`)
+    if (opts.id !== undefined) { where.push('u.id = ?'); params.push(opts.id) }
+    if (opts.q) {
+      // instr, not LIKE: '%' and '_' in the search text stay literal.
+      where.push(`(instr(lower(u.handle), ?) > 0 OR instr(lower(u.display_name), ?) > 0 OR (au.isAnonymous IS NOT 1 AND instr(lower(au.email), ?) > 0))`)
+      const q = opts.q.toLowerCase().replace(/^@/, '')
+      params.push(q, q, q)
+    }
+    if (cursor) { where.push('((u.created_at < ?) OR (u.created_at = ? AND u.id < ?))'); params.push(cursor.createdAt, cursor.createdAt, cursor.id) }
+    const rows = this.raw.prepare(
+      `SELECT u.id AS id, u.handle AS handle, u.display_name AS displayName, u.kind AS kind,
+              u.created_at AS created_at, u.feed_url AS feedUrl, au.emailVerified AS emailVerified,
+              au.isAnonymous AS anon, au.email AS email, ${personVisibleSql('u')} AS visible
+       FROM users u LEFT JOIN user au ON au.id = u.auth_user_id
+       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
+       ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
+    ).all(...params, lim + 1) as Array<{ id: string; created_at: string; handle: string; displayName: string; kind: 'local' | 'remote'; feedUrl: string | null; emailVerified: number | null; anon: number | null; email: string | null; visible: number }>
     const { page, nextCursor } = splitPage(rows, lim)
     return {
diff --git a/core/test/admin-sources.test.ts b/core/test/admin-sources.test.ts
new file mode 100644
index 0000000..d16e884
--- /dev/null
+++ b/core/test/admin-sources.test.ts
@@ -0,0 +1,233 @@
+import { test, expect } from 'vitest'
+import { randomUUID } from 'node:crypto'
+import { makeTestApp } from './approval-helper.ts'
+import { drainReconciliation } from '../src/logical/reconcile.ts'
+import { createAcquisition, failAcquisition } from '../src/logical/acquisition.ts'
+import { resolveVerificationBatch } from '../src/logical/verification.ts'
+
+type T = Awaited<ReturnType<typeof makeTestApp>>
+const NOW = '2026-12-28T12:00:00.000Z'
+const lookupFn = async () => [{ address: '93.184.216.34', family: 4 }]
+const RIVER = 'https://river.test/users/rss.xml'
+const feedXml = (guids: string[], title = 'Pills') =>
+  `<rss version="2.0"><channel><title>${title}</title>${guids.map((g) => `<item><guid isPermaLink="true">https://x.test/${g}</guid><title>${g}</title><description>body ${g}</description></item>`).join('')}</channel></rss>`
+
+function source(t: T, url: string, o: { provenance?: string; governance?: string; operation?: string; federation?: 'approved' | 'pending'; overridden?: 0 | 1 } = {}): string {
+  const id = randomUUID()
+  t.repo.raw.prepare(
+    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, admin_retained, overridden, created_at) VALUES (?, ?, 'single_publisher', ?, ?, ?, 0, ?, ?)`,
+  ).run(id, url, o.operation ?? 'enabled', o.governance ?? 'allowed', o.provenance ?? 'user_subscription', o.overridden ?? 0, NOW)
+  if (o.federation) t.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(id, o.federation, NOW, NOW)
+  return id
+}
+const author = (t: T, url: string, o: Parameters<typeof source>[2] = {}) => source(t, url, { provenance: 'origin_verification', ...o })
+const follow = (t: T, ownerId: string, sourceId: string, state = 'active', at = NOW) =>
+  t.repo.raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, ?, ?)`).run(randomUUID(), ownerId, sourceId, state, at)
+async function poll(t: T, id: string, xml: string) {
+  const acq = createAcquisition({ db: t.db, lookupFn, fetchFn: async () => new Response(xml, { headers: { 'content-type': 'application/rss+xml' } }) })
+  await acq.acquireSource(id, { kind: 'scheduled' })
+  await drainReconciliation({ store: t.store, now: () => new Date().toISOString() })
+}
+const exists = (t: T, id: string) => t.repo.raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(id) !== undefined
+const governance = (t: T, id: string) => t.repo.raw.prepare(`SELECT governance FROM remote_sources_v2 WHERE id = ?`).pluck().get(id)
+async function setup() {
+  const t = await makeTestApp()
+  const admin = await t.admin()
+  const adminId = (await t.me(admin)).user.id
+  const act = async (id: string, action: string) => {
+    const res = await t.send('POST', `/admin/sources/${id}/${action}`, admin, { commandId: randomUUID(), category: 'operator_policy' })
+    expect(res.status, action).toBe(200)
+  }
+  const del = (id: string, block = false, commandId: string = randomUUID()) => t.send('POST', `/admin/sources/${id}/delete`, admin, { commandId, block })
+  const list = async (filter: string) => ((await (await t.send('GET', `/admin/sources?filter=${filter}`, admin)).json()) as { items: { source: { id: string }; status: string; name: string }[] }).items
+  const detail = async (id: string) => (await (await t.send('GET', `/admin/sources/${id}`, admin)).json()) as { group: string; status: string; deletePreview: object | null }
+  return { t, admin, adminId, act, del, list, detail }
+}
+
+test('every source is in exactly one group', async () => {
+  const { t, act, list, detail } = await setup()
+  const converted = source(t, 'https://old.test/rss.xml', { provenance: 'migration', federation: 'approved' })
+  const ids = {
+    connected: source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' }),
+    pending: source(t, 'https://pending.test/rss.xml', { provenance: 'migration', governance: 'quarantined', federation: 'pending' }),
+    ownInstance: author(t, 'https://river.test/users/self/feed.xml', { federation: 'approved' }),
+    converted,
+  }
+  const authors = [author(t, 'https://river.test/users/mara/feed.xml'), author(t, 'https://old.test/users/joel/feed.xml')]
+  const feeds = [source(t, 'https://blog.test/feed.xml'), author(t, 'https://gone.test/users/ada/feed.xml'), source(t, 'https://river.test/podcast.xml')]
+  await act(converted, 'revoke')
+  expect((await list('instance')).map((s) => s.source.id).sort()).toEqual(Object.values(ids).sort())
+  expect((await list('feed')).map((s) => s.source.id).sort()).toEqual([...feeds].sort())
+  for (const id of authors) expect((await detail(id)).group).toBe('author')
+  expect((await detail(converted)).status).toBe('revoked')
+  expect((await detail(ids.pending)).status).toBe('pending')
+})
+
+test('a feed is deleted from any state, with its posts and followers, and can be added again', async () => {
+  const { t, adminId, act, del, detail } = await setup()
+  const states: ((id: string) => Promise<void>)[] = [
+    async () => {}, (id) => act(id, 'pause'), (id) => act(id, 'quarantine'), (id) => act(id, 'block'),
+    async (id) => { await act(id, 'quarantine'); await act(id, 'block') },
+  ]
+  for (const [i, prepare] of states.entries()) {
+    const id = source(t, `https://feed${i}.test/rss.xml`)
+    follow(t, adminId, id)
+    await poll(t, id, feedXml([`a${i}`, `b${i}`]))
+    expect((await detail(id)).deletePreview).toEqual({ posts: 2, followers: 1, authors: 0, keptAuthors: 0 })
+    await prepare(id)
+    const res = await del(id)
+    expect(res.status).toBe(200)
+    expect(await res.json()).toMatchObject({ kind: 'deleted', canonicalUrl: `https://feed${i}.test/rss.xml`, posts: 2 })
+    expect(exists(t, id)).toBe(false)
+  }
+  expect(t.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE origin = 'remote'`).pluck().get()).toBe(0)
+  expect(t.store.isTombstoned('https://feed0.test/rss.xml')).toBe(false)
+  expect(t.repo.raw.pragma('foreign_key_check')).toEqual([])
+})
+
+test('a post another feed also carries survives, and is not counted', async () => {
+  const { t, adminId, del, detail } = await setup()
+  const [a, b] = [source(t, 'https://a.test/rss.xml'), source(t, 'https://b.test/rss.xml')]
+  for (const id of [a, b]) { follow(t, adminId, id); await poll(t, id, feedXml(['shared'])) }
+  expect((await detail(a)).deletePreview).toMatchObject({ posts: 0 })
+  await del(a)
+  expect(await (await t.app.request('/timeline')).text()).toContain('body shared')
+})
+
+test('repeating a delete replays it; the same id for another delete is refused', async () => {
+  const { t, del } = await setup()
+  const [a, b] = [source(t, 'https://a.test/rss.xml'), source(t, 'https://b.test/rss.xml')]
+  const first = await (await del(a, false, 'once')).json()
+  expect(await (await del(a, false, 'once')).json()).toEqual(first)
+  expect((await del(b, false, 'once')).status).toBe(409)
+  expect(exists(t, b)).toBe(true)
+  expect((await del('nope')).status).toBe(404)
+})
+
+test('an instance takes its authors, keeps the followed ones, and blocking takes all', async () => {
+  for (const block of [false, true]) {
+    const { t, adminId, del, detail } = await setup()
+    const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
+    const mara = author(t, 'https://river.test/users/mara/feed.xml')
+    const joel = author(t, 'https://river.test/users/joel/feed.xml')
+    follow(t, adminId, mara)
+    expect((await detail(river)).deletePreview).toMatchObject({ authors: 1, keptAuthors: 1 })
+    expect((await detail(joel)).deletePreview).toBeNull()
+    expect((await del(joel)).status).toBe(409)
+    expect((await del(river, block)).status).toBe(200)
+    expect([river, joel, mara].map((id) => exists(t, id))).toEqual([false, false, !block])
+    if (!block) expect((await detail(mara)).group).toBe('feed')
+    for (const url of [RIVER, 'https://river.test/users/mara/feed.xml', 'https://river.test/users/joel/feed.xml']) expect(t.store.isTombstoned(url)).toBe(block)
+  }
+})
+
+test('a second instance on the same host keeps its authors', async () => {
+  const { t, del } = await setup()
+  const one = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
+  source(t, 'https://river.test/other.xml', { provenance: 'admin_federation', federation: 'approved' })
+  const mara = author(t, 'https://river.test/users/mara/feed.xml')
+  await del(one, true)
+  expect(exists(t, mara)).toBe(true)
+})
+
+test('a failure part-way leaves everything in place', async () => {
+  const { t, del } = await setup()
+  const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
+  const mara = author(t, 'https://river.test/users/mara/feed.xml')
+  t.repo.raw.exec(`CREATE TRIGGER boom BEFORE DELETE ON remote_sources_v2 WHEN old.id = '${river}' BEGIN SELECT RAISE(ABORT, 'boom'); END`)
+  expect((await del(river, true)).status).toBe(500)
+  expect([river, mara].map((id) => exists(t, id))).toEqual([true, true])
+  expect(t.store.isTombstoned(RIVER)).toBe(false)
+})
+
+test('Unblock is one step and wakes waiting followers', async () => {
+  const { t, adminId, act } = await setup()
+  const id = source(t, 'https://blog.test/feed.xml', { governance: 'quarantined' })
+  follow(t, adminId, id, 'pending')
+  await act(id, 'block'); await act(id, 'unblock')
+  expect(governance(t, id)).toBe('allowed')
+  expect(t.repo.raw.prepare(`SELECT state FROM source_subscriptions_v2 WHERE source_id = ?`).pluck().get(id)).toBe('active')
+})
+
+test('Block, Revoke, Unblock, Reconnect brings the authors back, except one judged by itself', async () => {
+  const { t, admin, act } = await setup()
+  const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
+  const mara = author(t, 'https://river.test/users/mara/feed.xml')
+  const joel = author(t, 'https://river.test/users/joel/feed.xml')
+  await act(joel, 'quarantine')
+  await act(river, 'block')
+  expect([mara, joel].map((id) => governance(t, id))).toEqual(['blocked', 'blocked'])
+  await act(river, 'revoke'); await act(river, 'unblock')
+  const res = await t.send('POST', '/admin/sources', admin, { url: RIVER, attributionMode: 'aggregate', category: 'operator_policy', commandId: randomUUID() })
+  expect(res.status).toBe(201)
+  expect([river, mara, joel].map((id) => governance(t, id))).toEqual(['allowed', 'allowed', 'quarantined'])
+})
+
+test('deleting a feed while it is being fetched breaks nothing and does not bring it back', async () => {
+  const { t, adminId, del } = await setup()
+  for (const [i, body] of [feedXml(['late']), 'not a feed'].entries()) {
+    const [id, other] = [source(t, `https://slow${i}.test/rss.xml`), source(t, `https://other${i}.test/rss.xml`)]
+    follow(t, adminId, id); follow(t, adminId, other)
+    const fetchFn = (async (url: string | URL | Request) => {
+      if (String(url).includes('slow')) await del(id)
+      return new Response(String(url).includes('slow') ? body : feedXml([`ok${i}`]), { headers: { 'content-type': 'application/rss+xml' } })
+    }) as typeof fetch
+    const run = await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(id, { kind: 'scheduled' })
+    expect('kind' in run).toBe(false)
+    t.store.recordHealth({ sourceId: id, outcome: 'operational_failure', now: NOW })
+    expect(exists(t, id)).toBe(false)
+  }
+  t.db.write((tx) => failAcquisition(tx, { runId: 'gone', sourceId: 'gone', now: NOW, outcome: 'operational_failure', category: 'feed_parse', diagnostic: null, findings: [{ kind: 'parser_item_error', evidenceJson: '{}' }] }))
+  expect(t.repo.raw.pragma('foreign_key_check')).toEqual([])
+})
+
+test('a blocked author feed is not created again by a reused verification response', async () => {
+  const { t, adminId } = await setup()
+  const relay = source(t, 'https://relay.test/rss.xml')
+  follow(t, adminId, relay)
+  await poll(t, relay, feedXml(['p1']))
+  const raw = t.repo.raw
+  const item = raw.prepare(`SELECT id FROM logical_items_v2`).pluck().get() as string
+  const permalink = raw.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND logical_item_id = ?`).pluck().get(item) as string
+  const url = 'https://river.test/users/mara/feed.xml'
+  raw.prepare(`INSERT INTO verification_checks_v2 (id, logical_item_id, source_id, publisher_feed_url, batch_key, state, created_at) VALUES ('c', ?, ?, ?, ?, 'pending', ?)`).run(item, relay, url, url, NOW)
+  raw.prepare(`INSERT INTO reconciliation_jobs_v2 (id, kind, verification_batch_key, status, attempts, next_attempt_at, created_at) VALUES ('j', 'verification', ?, 'processing', 0, ?, ?)`).run(url, NOW, NOW)
+  raw.prepare(`INSERT INTO blocked_source_tombstones_v2 (id, canonical_url, action, category, created_at, updated_at) VALUES ('t', ?, 'purge', 'operator_policy', ?, ?)`).run(url, NOW, NOW)
+  t.db.write((tx) => resolveVerificationBatch(tx, { claim: { kind: 'verification', jobId: 'j', batchKey: url }, now: NOW,
+    outcome: { kind: 'fetched', parsedItems: [{ normalizedPermalink: permalink, opaqueId: null }], publisherRedirect: null } } as never))
+  expect(raw.prepare(`SELECT count(*) FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(url)).toBe(0)
+  expect(raw.prepare(`SELECT status FROM reconciliation_jobs_v2 WHERE id = 'j'`).pluck().get()).toBe('reconciled')
+})
+
+test('deleting a person takes their own feeds; ticked, also the shared ones, never an instance', async () => {
+  for (const ticked of [false, true]) {
+    const { t, admin, adminId } = await setup()
+    const spammer = (await t.me(await t.register('spam@x.test'))).user.id
+    const [own, shared, joined] = ['own', 'shared', 'joined'].map((n) => source(t, `https://${n}.test/rss.xml`))
+    const river = source(t, RIVER, { provenance: 'user_subscription', federation: 'approved' })
+    for (const id of [own, shared, river]) follow(t, spammer, id, 'active', '2026-12-01T00:00:00.000Z')
+    follow(t, adminId, joined, 'active', '2026-12-01T00:00:00.000Z'); follow(t, spammer, joined)
+    follow(t, adminId, shared)
+    const d = (await (await t.send('GET', `/admin/people/${spammer}`, admin)).json()) as { feedsGone: number; otherFeeds: { id: string; followers: number }[] }
+    expect(d).toMatchObject({ email: 'spam@x.test', feedsGone: 1, otherFeeds: [{ id: shared, followers: 2 }] })
+    expect((await t.send('DELETE', `/admin/people/${spammer}${ticked ? '?feeds=1' : ''}`, admin)).status).toBe(200)
+    expect([own, shared, joined, river].map((id) => exists(t, id))).toEqual([false, !ticked, true, true])
+  }
+})
+
+test('the lists search by name and address, and show what a blocked feed says', async () => {
+  const { t, admin, adminId, act } = await setup()
+  const id = source(t, 'https://pills.test/rss.xml')
+  follow(t, adminId, id)
+  await poll(t, id, feedXml(['p1'], 'Cheap Pills Daily'))
+  await act(id, 'block')
+  for (const q of ['cheap pills', 'pills.test']) {
+    const r = (await (await t.send('GET', `/admin/sources?filter=feed&q=${encodeURIComponent(q)}`, admin)).json()) as { items: { name: string; status: string }[] }
+    expect(r.items).toMatchObject([{ name: 'Cheap Pills Daily', status: 'blocked' }])
+  }
+  const items = (await (await t.send('GET', `/admin/sources/${id}/items`, admin)).json()) as { items: { title: string; excerpt: string }[] }
+  expect(items.items).toMatchObject([{ title: 'p1', excerpt: 'body p1' }])
+  await t.register('zoe@x.test')
+  const people = (await (await t.send('GET', '/admin/people?q=zoe@', admin)).json()) as { items: unknown[] }
+  expect(people.items.length).toBe(0) // no core row until the first request
+})
diff --git a/core/test/logical-membership.test.ts b/core/test/logical-membership.test.ts
index 0e9cf30..c5e9cf3 100644
--- a/core/test/logical-membership.test.ts
+++ b/core/test/logical-membership.test.ts
@@ -123,7 +123,7 @@ test('approvedInstanceFor returns null when the only candidate is pending or has
 // ---- memberRowsPage / memberCounts — F2's approved-federation gate -----------
 
-test('memberRowsPage and memberCounts return empty for an instance with NO approved federation relationship', async () => {
+test('memberRowsPage and memberCounts return empty for a source that is not an instance', async () => {
   const { raw } = await fresh()
-  seedSource(raw, { id: 'inst', url: 'https://rss.chat/hub.xml', provenance: 'admin_federation' })
+  seedSource(raw, { id: 'inst', url: 'https://rss.chat/hub.xml', provenance: 'user_subscription' })
   seedSource(raw, { id: 'm1', url: 'https://rss.chat/users/a.xml' })
   const instance = { id: 'inst', canonical_url: 'https://rss.chat/hub.xml' }
diff --git a/core/test/source-admin-api.test.ts b/core/test/source-admin-api.test.ts
index 44938f2..f219331 100644
--- a/core/test/source-admin-api.test.ts
+++ b/core/test/source-admin-api.test.ts
@@ -212,10 +212,10 @@ test('the admin reads paginate and project summary/detail/subresources', async (
   // 'push' / 'pushExpiresAt' joined the DTOs in V4 Task 1 (all-null until a lease exists);
   // 'retention' / 'addedBy' joined in admin-governance-visibility Task 1.
-  expect(Object.keys(page1.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'push', 'retention', 'source', 'subscriptionCounts'])
+  expect(Object.keys(page1.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'group', 'lastFetchedAt', 'name', 'push', 'retention', 'source', 'status', 'subscriptionCounts'])
 
   const detail = await app.request(`/admin/sources/${first}`, { headers: { cookie } })
   expect(detail.status).toBe(200)
   const detailJson = await detail.json()
-  expect(Object.keys(detailJson).sort()).toEqual(['addedBy', 'federationStatus', 'latestAudit', 'push', 'pushExpiresAt', 'retention', 'source', 'subscriptionCounts'])
+  expect(Object.keys(detailJson).sort()).toEqual(['addedBy', 'deletePreview', 'federationStatus', 'group', 'lastFetchedAt', 'latestAudit', 'name', 'push', 'pushExpiresAt', 'retention', 'source', 'status', 'subscriptionCounts'])
   expect(detailJson.subscriptionCounts).toEqual({ active: 1, pending: 0, pendingReview: 0 })
   expect((await app.request(`/admin/sources/${randomUUID()}`, { headers: { cookie } })).status).toBe(404)
@@ -263,5 +263,5 @@ test('GET /admin/sources/:id/members and /members/counts page and count members,
   expect(page1.nextCursor).toEqual(expect.any(String))
   // per-row shape matches listSourceSummaries's own projection
-  expect(Object.keys(page1.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'push', 'retention', 'source', 'subscriptionCounts'])
+  expect(Object.keys(page1.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'group', 'lastFetchedAt', 'name', 'push', 'retention', 'source', 'status', 'subscriptionCounts'])
 
   const page2 = await (await app.request(`/admin/sources/${instanceId}/members?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`, { headers: { cookie } })).json()
diff --git a/core/test/source-cascade.test.ts b/core/test/source-cascade.test.ts
index 24dfd72..c02fcfc 100644
--- a/core/test/source-cascade.test.ts
+++ b/core/test/source-cascade.test.ts
@@ -167,5 +167,5 @@ test('instance allow lifts quarantined members, skips a blocked member, and acti
 // --- Case 3: block / unblock are absolute (overridden included) ---
 
-test('block moves every member — overridden included — to blocked; a later unblock returns every member to quarantined', async () => {
+test('block moves every member — overridden included — to blocked; a later unblock allows them again, except the overridden one', async () => {
   const repo = await createSqliteRepository(':memory:')
   const raw = repo.raw
@@ -189,5 +189,5 @@ test('block moves every member — overridden included — to blocked; a later u
     commandId: 'c2', actorId: admin.id, actorKind: 'administrator',
   })
-  expect(governance(raw, memberA)).toBe('quarantined')
+  expect(governance(raw, memberA)).toBe('allowed')
   expect(governance(raw, memberOverridden)).toBe('quarantined')
 
diff --git a/core/test/source-lifecycle.test.ts b/core/test/source-lifecycle.test.ts
index bebc7ed..2ae011c 100644
--- a/core/test/source-lifecycle.test.ts
+++ b/core/test/source-lifecycle.test.ts
@@ -67,5 +67,5 @@ const success = [
   ['approve', 'pending', 'approved'], ['reject', 'pending', 'none'],
   ['revoke', 'approved', 'none'], ['block', 'allowed', 'blocked'],
-  ['block', 'quarantined', 'blocked'], ['unblock', 'blocked', 'quarantined'],
+  ['block', 'quarantined', 'blocked'], ['unblock', 'blocked', 'allowed'],
 ] as const
 
diff --git a/core/test/source-reads.test.ts b/core/test/source-reads.test.ts
index 61b767c..23a9869 100644
--- a/core/test/source-reads.test.ts
+++ b/core/test/source-reads.test.ts
@@ -74,5 +74,5 @@ test('listSourceSummaries paginates stably across equal timestamps and SourceSum
   // 'push' joined the DTO in V4 Task 1 (all-null until a lease exists);
   // 'retention'/'addedBy' joined in the admin-governance-visibility Task 1.
-  expect(Object.keys(first.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'push', 'retention', 'source', 'subscriptionCounts'])
+  expect(Object.keys(first.items[0]).sort()).toEqual(['addedBy', 'federationStatus', 'group', 'lastFetchedAt', 'name', 'push', 'retention', 'source', 'status', 'subscriptionCounts'])
   expect(first.items[0].push).toEqual({ mode: null, state: null, endpointFingerprint: null })
   expect(first.items[0].retention).toBeNull()
````

---

### Task 2: Web — the three pages

**Files:**
- Create: `web/src/lib/admin-types.ts`, `web/src/lib/server/admin-sources.ts`, `web/src/lib/SourceAdmin.svelte`, `web/src/routes/admin/instances/`, `web/src/routes/admin/admin-lists.test.ts`
- Replace: `web/src/routes/admin/feeds/`, `web/src/routes/admin/users/`, `web/src/routes/admin/sources/[sourceId]/+page.server.ts` (now a redirect)
- Modify: `web/src/app.css`, `web/src/lib/{api,logical-api,logical-types}.ts`, `web/src/routes/admin/+layout.svelte`, two existing tests

**Interfaces:** consumes Task 1's routes. Use `ui-ux-pro-max` and `svelte-runes` when reviewing.

- [ ] **Step 1: Remove what is replaced, then apply**

```bash
git rm -q -- \
  ':(literal)web/src/routes/admin/feeds/+page.server.ts' \
  ':(literal)web/src/routes/admin/feeds/+page.svelte' \
  ':(literal)web/src/routes/admin/users/+page.server.ts' \
  ':(literal)web/src/routes/admin/users/+page.svelte' \
  ':(literal)web/src/routes/admin/sources/[sourceId]/+page.server.ts' \
  ':(literal)web/src/lib/server/source-detail.ts' \
  ':(literal)web/src/routes/admin/feeds/feeds.render.test.ts' \
  ':(literal)web/src/routes/admin/feeds/source-actions.test.ts' \
  ':(literal)web/src/routes/admin/sources/[sourceId]/+page.svelte' \
  ':(literal)web/src/routes/admin/sources/[sourceId]/source-detail.test.ts' \
  ':(literal)web/src/routes/admin/users/users-actions.test.ts' \
  ':(literal)web/src/routes/admin/users/users.render.test.ts'
sed -n '/^````diff task2$/,/^````$/p' docs/superpowers/plans/2026-12-28-admin-instances-feeds-users.md | sed '1d;$d' | git apply --index
```

- [ ] **Step 2: Test, type-check, build**

Run: `(cd web && env -u CORE_API_URL npx vitest run && npx svelte-check --tsconfig ./tsconfig.json --threshold error && npx vite build)`
Expected: all pass, 0 errors, build done.

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(web): admin pages for instances, feeds and users, with one-step delete"
```

````diff task2
diff --git a/web/src/app.css b/web/src/app.css
index 6009162..6347433 100644
--- a/web/src/app.css
+++ b/web/src/app.css
@@ -2044,2 +2044,201 @@ body .carta-emoji {
 	--contrast-background: var(--color-background);
 }
+
+/* Admin list + open item (/admin/instances, /feeds, /users). One side at a time when
+   narrow: `has-open` decides which, so it works without JavaScript. */
+
+.admin-split {
+	display: grid;
+	gap: var(--space-lg);
+	padding-block: var(--space-md);
+}
+
+.admin-split.has-open .admin-list {
+	display: none;
+}
+
+.admin-split:not(.has-open) .admin-item {
+	display: none;
+}
+
+.admin-split > * {
+	min-width: 0;
+}
+
+.admin-split ul {
+	list-style: none;
+	margin: 0;
+	padding: 0;
+}
+
+.admin-split form,
+.admin-split .ask {
+	display: grid;
+	gap: var(--space-sm);
+	justify-items: start;
+	margin: 0;
+}
+
+.admin-split p {
+	margin: 0;
+	overflow-wrap: anywhere;
+}
+
+.admin-split summary {
+	min-height: 44px;
+	display: flex;
+	align-items: center;
+	cursor: pointer;
+	font-family: var(--font-heading);
+	font-weight: var(--font-heading-weight);
+}
+
+.admin-split summary::before {
+	content: '▸';
+	margin-right: var(--space-sm);
+}
+
+.admin-split details[open] > summary::before {
+	content: '▾';
+}
+
+.admin-split .btn-secondary {
+	background: transparent;
+	color: var(--color-foreground);
+	border-color: var(--color-divider);
+}
+
+.admin-split .btn-secondary:hover {
+	background: color-mix(in srgb, var(--color-foreground) 7%, transparent);
+}
+
+.admin-split .btn-danger {
+	background: transparent;
+	color: var(--color-destructive);
+	border-color: var(--color-destructive);
+}
+
+.admin-split .btn-danger:hover {
+	background: color-mix(in srgb, var(--color-destructive) 10%, transparent);
+}
+
+.admin-split button {
+	min-height: 44px;
+}
+
+.admin-split .ask {
+	border-left: 2px solid var(--color-destructive);
+	padding: var(--space-xs) 0 var(--space-xs) var(--space-md);
+	max-width: 60ch;
+}
+
+.admin-split .ask label {
+	min-height: 44px;
+	display: flex;
+	align-items: center;
+	gap: var(--space-sm);
+}
+
+.admin-split .verbs {
+	display: flex;
+	flex-wrap: wrap;
+	gap: var(--space-sm);
+}
+
+.admin-split .delete > summary {
+	color: var(--color-destructive);
+}
+
+.admin-list > form[role='search'] input {
+	width: 100%;
+}
+
+.admin-list > ul > li {
+	display: flex;
+	border-bottom: 1px solid var(--color-border);
+	border-left: 2px solid transparent;
+}
+
+.admin-list > ul > li.open {
+	border-left-color: var(--color-accent);
+}
+
+.admin-list .tick {
+	display: grid;
+	place-items: center;
+	width: 44px;
+	flex: none;
+	cursor: pointer;
+}
+
+.admin-list > ul a {
+	flex: 1;
+	min-width: 0;
+	padding: var(--space-sm) 0;
+	color: inherit;
+	text-decoration: none;
+	overflow-wrap: anywhere;
+	display: grid;
+}
+
+.admin-list > ul a > span,
+.admin-item .facts,
+.admin-item .rows li > :not(a) {
+	color: var(--color-secondary);
+	font-size: 0.875rem;
+}
+
+.admin-item {
+	display: grid;
+	gap: var(--space-md);
+	align-content: start;
+}
+
+.admin-item h2 {
+	margin: 0;
+	overflow-wrap: anywhere;
+}
+
+.admin-item h3.label {
+	margin: var(--space-sm) 0 calc(-1 * var(--space-sm));
+	padding-top: var(--space-3);
+	border-top: 2px solid var(--color-divider);
+}
+
+.admin-item .rows li {
+	display: flex;
+	flex-wrap: wrap;
+	justify-content: space-between;
+	gap: var(--space-xs) var(--space-md);
+	padding: var(--space-sm) 0;
+	border-bottom: 1px solid var(--color-border);
+	overflow-wrap: anywhere;
+}
+
+@media (min-width: 768px) {
+	.admin-split {
+		grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
+		gap: 0;
+	}
+
+	.admin-split.has-open .admin-list,
+	.admin-split:not(.has-open) .admin-item {
+		display: grid;
+	}
+
+	.admin-list {
+		display: grid;
+		align-content: start;
+		gap: var(--space-md);
+		border-right: 2px solid var(--color-divider);
+		padding-right: var(--space-md);
+	}
+
+	.admin-item {
+		padding-left: var(--space-lg);
+	}
+
+	.admin-item .back {
+		display: none;
+	}
+}
diff --git a/web/src/lib/SourceAdmin.svelte b/web/src/lib/SourceAdmin.svelte
new file mode 100644
index 0000000..df81bdd
--- /dev/null
+++ b/web/src/lib/SourceAdmin.svelte
@@ -0,0 +1,163 @@
+<script lang="ts">
+	import { enhance } from '$app/forms'
+	import RelativeTime from '$lib/RelativeTime.svelte'
+	import { VERB_LABEL, count, followersOf, here, nextId, verbsFor } from '$lib/admin-types'
+	import type { loadSources } from '$lib/server/admin-sources'
+
+	type Form = { error?: string; done?: boolean; results?: { name: string; error: string | null }[] } | null
+	let { data, form }: { data: Awaited<ReturnType<typeof loadSources>>; form: Form } = $props()
+
+	const one = $derived(data.page === 'instances' ? 'instance' : 'feed')
+	const d = $derived(data.detail)
+	const qs = $derived(here(data, d?.source.id))
+	const link = (id: string) => `/admin/${data.page}?${here(data, id).slice(1)}`
+</script>
+
+{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
+{#if form?.done}<p class="notice confirm" role="status">Done.</p>{/if}
+{#if data.deleted && !form}<p class="notice confirm" role="status">Deleted.</p>{/if}
+{#if form?.results}
+	<ul class="notice" role="status">
+		{#each form.results as r, i (i)}<li>{r.name}: {r.error ?? 'done'}</li>{:else}<li>Nothing was ticked.</li>{/each}
+	</ul>
+{/if}
+
+<div class="admin-split" class:has-open={d}>
+	<section class="admin-list" aria-label={data.page}>
+		<form method="GET" role="search">
+			<label class="label" for="q">Search {data.page}</label>
+			<input id="q" name="q" type="search" value={data.q ?? ''} />
+		</form>
+		<ul>
+			{#each data.list as s (s.source.id)}
+				<li class:open={s.source.id === d?.source.id}>
+					<label class="tick"><input type="checkbox" name="pick" form="bulk" value="{s.source.id}|{s.name}" /><span class="visually-hidden">Select {s.name}</span></label>
+					<a href={link(s.source.id)} aria-current={s.source.id === d?.source.id ? 'true' : undefined}>
+						<strong>{s.name}</strong>
+						<span>{#if s.group !== 'instance'}{s.addedBy[0] ? `@${s.addedBy[0].handle}` : 'Found automatically'}{:else if s.lastFetchedAt}fetched <RelativeTime datetime={s.lastFetchedAt} />{:else}never fetched{/if} · <span class="label">{s.status}</span></span>
+					</a>
+				</li>
+			{:else}
+				<li>{data.q ? 'Nothing matches.' : `No ${data.page} yet.`}</li>
+			{/each}
+		</ul>
+		{#if data.nextCursor}<a class="older" href="/admin/{data.page}?{here({ q: data.q, cursor: data.nextCursor }).slice(1)}">More {data.page}</a>{/if}
+		{#if data.list.length}
+			<form id="bulk" method="POST" action="?/bulk{qs}" use:enhance>
+				<input type="hidden" name="commandId" value={data.commandId} />
+				<details>
+					<summary>With the ticked {data.page}</summary>
+					<div class="verbs">
+						{#each ['pause', 'quarantine', 'block'] as v (v)}<button class="btn-secondary" name="verb" value={v}>{VERB_LABEL[v]}</button>{/each}
+					</div>
+					<div class="ask">
+						<p>Delete them with their posts{data.page === 'instances' ? ' and authors' : ''}? This can't be undone.</p>
+						<label><input type="checkbox" name="block" value="1" /> Also block these addresses</label>
+						<button class="btn-danger" name="verb" value="delete">Delete ticked</button>
+					</div>
+				</details>
+			</form>
+		{/if}
+		{#if data.page === 'instances'}
+			<details>
+				<summary>Add instance</summary>
+				<form method="POST" action="?/connect{qs}" use:enhance>
+					<input type="hidden" name="commandId" value={data.commandId} />
+					<label for="add-url">Address of its feed</label>
+					<input id="add-url" name="url" type="url" required placeholder="https://their-site.example/users/rss.xml" />
+					<button>Add instance</button>
+				</form>
+			</details>
+		{:else}
+			<details>
+				<summary>Blocked addresses ({data.blocked.length})</summary>
+				<form method="POST" action="?/unblockAddress{qs}" use:enhance>
+					<input type="hidden" name="commandId" value={data.commandId} />
+					<ul>
+						{#each data.blocked as b (b.id)}<li><label><input type="checkbox" name="pick" value="{b.id}|{b.url}" /> {b.url}</label></li>{:else}<li>None.</li>{/each}
+					</ul>
+					{#if data.blocked.length}<p>Unblocking lets an address be added again. It brings nothing back.</p><button class="btn-secondary">Unblock ticked</button>{/if}
+				</form>
+			</details>
+		{/if}
+	</section>
+
+	<section class="admin-item" aria-label="Details">
+		{#if d}
+			{@const p = d.deletePreview}
+			<a class="back label" href="/admin/{data.page}?{here(data).slice(1)}">← All {data.page}</a>
+			<p class="label">{d.group === 'author' ? 'author feed' : d.group} · {d.status}</p>
+			<h2>{d.name}</h2>
+			<p class="facts">{d.source.canonicalUrl} · {#if d.lastFetchedAt}last fetched <RelativeTime datetime={d.lastFetchedAt} />{:else}never fetched{/if}</p>
+
+			<div class="verbs">
+				{#each verbsFor(d) as v (v)}
+					{#if v === 'reconnect'}
+						<form method="POST" action="?/connect{qs}" use:enhance>
+							<input type="hidden" name="commandId" value={data.commandId} /><input type="hidden" name="url" value={d.source.canonicalUrl} />
+							<button class="btn-secondary">Reconnect</button>
+						</form>
+					{:else}
+						<form method="POST" action="?/act{qs}" use:enhance>
+							<input type="hidden" name="commandId" value="{data.commandId}:{v}" /><input type="hidden" name="id" value={d.source.id} />
+							<button class="btn-secondary" name="verb" value={v}>{VERB_LABEL[v]}</button>
+						</form>
+					{/if}
+				{/each}
+			</div>
+			{#if p}
+				{#key d.source.id}
+					<details class="delete">
+						<summary>Delete</summary>
+						<form class="ask" method="POST" action="?/act{here(data)}" use:enhance>
+							<input type="hidden" name="commandId" value="{data.commandId}:delete" /><input type="hidden" name="id" value={d.source.id} />
+							<input type="hidden" name="next" value={nextId(data.list.map((s) => s.source.id), d.source.id)} />
+							<p><strong>Delete this {one}{p.authors ? `, ${count(p.authors, 'author')}` : ''} and {count(p.posts, 'post')}?</strong></p>
+							<p>
+								{#if p.followers}{count(p.followers, 'person follows', 'people follow')} what you delete.{/if}
+								{#if p.keptAuthors}{count(p.keptAuthors, 'author')} someone here follows will stay as a normal feed, unless you also block.{/if}
+								This can't be undone.
+							</p>
+							<label><input type="checkbox" name="block" value="1" /> {d.group === 'instance' ? 'Also block this instance and all its authors' : 'Also block this address, so nobody can add it again'}</label>
+							<button class="btn-danger" name="verb" value="delete">Delete {one}</button>
+						</form>
+					</details>
+				{/key}
+			{:else}
+				<p class="notice">This author's posts arrive with their instance, so deleting only this feed would hide nothing. Delete or block the instance instead.</p>
+			{/if}
+
+			{#if d.group === 'instance'}
+				<h3 class="label">Authors · {data.authors.length}{data.moreAuthors ? '+' : ''}</h3>
+				<ul class="rows">
+					{#each data.authors as a (a.source.id)}<li><a href={link(a.source.id)}>{a.name}</a><span>{a.source.canonicalUrl} · {a.status}</span></li>{:else}<li>None yet.</li>{/each}
+				</ul>
+			{:else}
+				<h3 class="label">Added by</h3>
+				<ul class="rows">
+					{#if d.addedBy[0]}<li><a href="/admin/users?q={encodeURIComponent(d.addedBy[0].handle)}">@{d.addedBy[0].handle}</a><span>longest-standing follower</span></li>{:else}<li>Found automatically</li>{/if}
+				</ul>
+			{/if}
+			<h3 class="label">Followed by {followersOf(d)}</h3>
+			<ul class="rows">{#each d.addedBy as a (a.handle)}<li><a href="/admin/users?q={encodeURIComponent(a.handle)}">@{a.handle}</a></li>{/each}</ul>
+			<h3 class="label">Recent posts</h3>
+			<ul class="rows">{#each data.posts as i (i.id)}<li><a href="/admin/items/{encodeURIComponent(i.id)}">{i.text}</a><RelativeTime datetime={i.at} /></li>{:else}<li>None.</li>{/each}</ul>
+
+			<details>
+				<summary>Technical details</summary>
+				<form method="POST" action="?/refresh{qs}" use:enhance>
+					<input type="hidden" name="commandId" value="{data.commandId}:refresh" /><input type="hidden" name="id" value={d.source.id} />
+					<button class="btn-secondary">Refresh now</button> <a href="/admin/sources/{encodeURIComponent(d.source.id)}/runs">Run history</a>
+				</form>
+				<form method="POST" action="?/act{qs}" use:enhance>
+					<input type="hidden" name="commandId" value="{data.commandId}:mode" /><input type="hidden" name="id" value={d.source.id} />
+					<label for="mode">Attribution mode</label>
+					<select id="mode" name="attributionMode" value={d.source.attributionMode}><option value="single_publisher">single publisher</option><option value="aggregate">aggregate</option></select>
+					<button class="btn-secondary" name="verb" value="mode">Change</button>
+				</form>
+			</details>
+		{:else}
+			<p>{data.missing ? 'That item no longer exists.' : `Choose an ${one === 'feed' ? 'item' : one} from the list.`}</p>
+		{/if}
+	</section>
+</div>
diff --git a/web/src/lib/admin-types.ts b/web/src/lib/admin-types.ts
new file mode 100644
index 0000000..868e3bd
--- /dev/null
+++ b/web/src/lib/admin-types.ts
@@ -0,0 +1,42 @@
+export interface AdminSource {
+	source: { id: string; canonicalUrl: string; attributionMode: 'single_publisher' | 'aggregate'; createdAt: string }
+	group: 'instance' | 'author' | 'feed'
+	status: 'blocked' | 'pending' | 'quarantined' | 'paused' | 'revoked' | 'active'
+	name: string
+	lastFetchedAt: string | null
+	federationStatus: 'none' | 'pending' | 'approved'
+	subscriptionCounts: { active: number; pending: number; pendingReview: number }
+	addedBy: { handle: string; displayName: string }[]
+}
+export interface AdminSourceDetail extends AdminSource {
+	deletePreview: { posts: number; followers: number; authors: number; keptAuthors: number } | null
+}
+
+export const VERB_LABEL: Record<string, string> = {
+	pause: 'Pause', resume: 'Resume', quarantine: 'Quarantine', allow: 'Allow', approve: 'Approve', reject: 'Reject',
+	revoke: 'Revoke', reconnect: 'Reconnect', block: 'Block', unblock: 'Unblock'
+}
+
+// What an item offers in its present state: an action or its way back, never both.
+export function verbsFor(s: Pick<AdminSource, 'group' | 'status' | 'federationStatus'>): string[] {
+	if (s.status === 'blocked') return ['unblock']
+	if (s.status === 'pending') return ['approve', 'reject', 'block']
+	const link = s.group !== 'instance' ? [] : [s.federationStatus === 'none' ? 'reconnect' : 'revoke']
+	if (s.status === 'quarantined') return ['allow', 'block', ...link]
+	return [s.status === 'paused' ? 'resume' : 'pause', 'quarantine', 'block', ...link]
+}
+export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
+export const followersOf = (s: AdminSource) => s.subscriptionCounts.active + s.subscriptionCounts.pending + s.subscriptionCounts.pendingReview
+
+// The item to open after a delete: the one below, else the one above.
+export function nextId(ids: string[], id: string): string {
+	const i = ids.indexOf(id)
+	return i < 0 ? '' : (ids[i + 1] ?? ids[i - 1] ?? '')
+}
+export function here(d: { q: string | null; cursor: string | null }, open?: string | null): string {
+	const p = new URLSearchParams()
+	if (d.q) p.set('q', d.q)
+	if (d.cursor) p.set('cursor', d.cursor)
+	if (open) p.set('open', open)
+	return p.size ? `&${p}` : ''
+}
diff --git a/web/src/lib/api.test.ts b/web/src/lib/api.test.ts
index 5746749..6ec9655 100644
--- a/web/src/lib/api.test.ts
+++ b/web/src/lib/api.test.ts
@@ -4,7 +4,5 @@ import {
 	getMe,
 	getAdminOverview,
-	listAdminUsers,
 	editPost,
-	deleteLocalAccount,
 	deletePost,
 	listDeviceSessions,
@@ -62,18 +60,4 @@ test('getAdminOverview returns the snapshot and GETs /admin/overview', async ()
 	expect(f).toHaveBeenCalledWith('http://localhost:8787/admin/overview')
 })
-test('listAdminUsers returns {items, nextCursor} and GETs /admin/users', async () => {
-	const f = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: 'u1', handle: 'a', displayName: 'A', kind: 'local', emailVerified: true, createdAt: '', feedUrl: null }], nextCursor: null }), { status: 200 }))
-	const page = await listAdminUsers(f as unknown as typeof fetch)
-	expect(page.items[0].handle).toBe('a')
-	expect(page.nextCursor).toBeNull()
-	expect(f).toHaveBeenCalledWith('http://localhost:8787/admin/users')
-})
-
-test('listAdminUsers encodes the cursor as a query param', async () => {
-	const f = vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: 'next 1' }), { status: 200 }))
-	const page = await listAdminUsers(f as unknown as typeof fetch, 'cur sor')
-	expect(page.nextCursor).toBe('next 1')
-	expect(f).toHaveBeenCalledWith('http://localhost:8787/admin/users?cursor=cur%20sor')
-})
 test('getAdminOverview surfaces the core error message', async () => {
 	const f = vi.fn(async () => new Response(JSON.stringify({ error: 'admin only' }), { status: 403 }))
@@ -88,13 +72,4 @@ test('editPost PATCHes /posts/:id with the content', async () => {
 })
 
-test('deleteLocalAccount DELETEs the url-encoded handle', async () => {
-	const f = vi.fn(async (..._a: unknown[]) => new Response(null, { status: 200 }))
-	await deleteLocalAccount(f as unknown as typeof fetch, 'a b')
-	expect(f).toHaveBeenCalledWith('http://localhost:8787/admin/users/a%20b', { method: 'DELETE' })
-})
-test('deleteLocalAccount surfaces the core error', async () => {
-	const f = vi.fn(async () => new Response(JSON.stringify({ error: 'not a local account' }), { status: 409 }))
-	await expect(deleteLocalAccount(f as unknown as typeof fetch, 'x')).rejects.toThrow('not a local account')
-})
 // Core's DELETE /admin/posts/:id REQUIRES a JSON body ({category, note?}) —
 // sending none 400s "category invalid" (the Critical this test pins).
diff --git a/web/src/lib/api.ts b/web/src/lib/api.ts
index 7ae6432..070fd8c 100644
--- a/web/src/lib/api.ts
+++ b/web/src/lib/api.ts
@@ -144,15 +144,12 @@ export interface AdminUserRow {
 }
 
-// Cursor-paginated (Task 3): mirrors listAdminSources' shape ({items, nextCursor}).
-export async function listAdminUsers(f: typeof fetch, cursor?: string): Promise<{ items: AdminUserRow[]; nextCursor: string | null }> {
-	const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
-	const res = await f(`${base()}/admin/users${qs}`)
-	if (!res.ok) throw new Error(await errorMessage(res, 'listAdminUsers failed'))
-	return (await res.json()) as { items: AdminUserRow[]; nextCursor: string | null }
-}
-
-export async function deleteLocalAccount(f: typeof fetch, handle: string): Promise<void> {
-	const res = await f(`${base()}/admin/users/${encodeURIComponent(handle)}`, { method: 'DELETE' })
-	if (!res.ok) throw new Error(await errorMessage(res, 'deleteLocalAccount failed'))
+export interface PersonDetail {
+	person: AdminUserRow
+	email: string | null
+	postCount: number
+	posts: { id: string; content: string; createdAt: string }[]
+	held: HeldPost[]
+	feedsGone: number
+	otherFeeds: { id: string; name: string; followers: number }[]
 }
 
@@ -449,6 +446,13 @@ export const getReview = (f: typeof fetch, o: { cursor?: string; who?: string; l
 export const approvePerson = (f: typeof fetch, { id, ...seen }: SeenPerson) =>
 	call<{ published: number; dropped: number }>(f, 'POST', `/admin/review/${encodeURIComponent(id)}/approve`, seen)
-export const deletePerson = (f: typeof fetch, id: string) => call(f, 'DELETE', `/admin/people/${encodeURIComponent(id)}`)
-export const banPerson = (f: typeof fetch, id: string, domain: boolean) => call<BanResult>(f, 'POST', `/admin/people/${encodeURIComponent(id)}/ban`, { domain })
+export const listPeople = (f: typeof fetch, o: { q?: string | null; cursor?: string | null }) => {
+	const p = new URLSearchParams()
+	if (o.q) p.set('q', o.q)
+	if (o.cursor) p.set('cursor', o.cursor)
+	return call<{ items: AdminUserRow[]; nextCursor: string | null }>(f, 'GET', `/admin/people?${p}`)
+}
+export const getPersonDetail = (f: typeof fetch, id: string) => call<PersonDetail>(f, 'GET', `/admin/people/${encodeURIComponent(id)}`)
+export const deletePerson = (f: typeof fetch, id: string, feeds = false) => call(f, 'DELETE', `/admin/people/${encodeURIComponent(id)}${feeds ? '?feeds=1' : ''}`)
+export const banPerson = (f: typeof fetch, id: string, domain: boolean, feeds = false) => call<BanResult>(f, 'POST', `/admin/people/${encodeURIComponent(id)}/ban`, { domain, feeds })
 export const deleteWaitingGuests = (f: typeof fetch) => call<{ deleted: number }>(f, 'DELETE', '/admin/review/guests')
 export const getBans = async (f: typeof fetch) => (await call<{ bans: Ban[] }>(f, 'GET', '/admin/bans')).bans
diff --git a/web/src/lib/logical-api.ts b/web/src/lib/logical-api.ts
index 408446b..2f5ce51 100644
--- a/web/src/lib/logical-api.ts
+++ b/web/src/lib/logical-api.ts
@@ -256,4 +256,3 @@ async function postModeration(f: typeof fetch, url: string, body: ModBody): Prom
 export const hideItem = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/items/${encodeURIComponent(id)}/hide`, body)
 export const restoreItem = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/items/${encodeURIComponent(id)}/restore`, body)
-export const purgeSource = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/sources/${encodeURIComponent(id)}/purge`, body)
 export const unblockTombstone = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/tombstones/${encodeURIComponent(id)}/unblock`, body)
diff --git a/web/src/lib/logical-types.ts b/web/src/lib/logical-types.ts
index 8b9e064..623e62c 100644
--- a/web/src/lib/logical-types.ts
+++ b/web/src/lib/logical-types.ts
@@ -127,5 +127,5 @@ export type AdminItemDetail = {
 	verification: AdminItemVerification[]
 }
-export type AdminSourceItemRow = { logicalItemId: string; state: AdminItemDetail['state']; timelineSortAt: string; hiddenAt: string | null }
+export type AdminSourceItemRow = { logicalItemId: string; state: AdminItemDetail['state']; timelineSortAt: string; hiddenAt: string | null; title: string | null; excerpt: string }
 export type ItemAuditEvent = { id: string; logicalItemId: string; commandId: string; actorId: string | null; actorKind: 'administrator' | 'system'; action: string; category: AuditCategory | null; note: string | null; resultJson: string; createdAt: string }
 export type TombstoneView = { id: string; canonicalUrl: string; action: 'block' | 'purge'; category: AuditCategory; note: string | null; createdAt: string; aliases: string[] }
diff --git a/web/src/lib/server/admin-sources.ts b/web/src/lib/server/admin-sources.ts
new file mode 100644
index 0000000..51ac292
--- /dev/null
+++ b/web/src/lib/server/admin-sources.ts
@@ -0,0 +1,113 @@
+import { fail, redirect } from '@sveltejs/kit'
+import type { Cookies, RequestEvent } from '@sveltejs/kit'
+import { authedFetch, base, cookieHeader } from './session'
+import { listSourceItems, listTombstones, refreshSource, unblockTombstone } from '$lib/logical-api'
+import { plaintext } from '$lib/plaintext'
+import type { AdminSource, AdminSourceDetail } from '$lib/admin-types'
+
+export type SourcePage = 'instances' | 'feeds'
+type Ctx = { fetch: typeof fetch; url: URL; cookies: Cookies }
+const fetcher = (e: Ctx) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))
+
+async function read<T>(f: typeof fetch, path: string): Promise<T> {
+	const res = await f(`${base()}${path}`)
+	if (!res.ok) throw new Error(`${path} ${res.status}`)
+	return (await res.json()) as T
+}
+
+export async function loadSources(e: Ctx, page: SourcePage) {
+	const f = fetcher(e)
+	const [q, cursor, open] = ['q', 'cursor', 'open'].map((k) => e.url.searchParams.get(k))
+	const params = new URLSearchParams({ filter: page === 'instances' ? 'instance' : 'feed' })
+	if (q) params.set('q', q)
+	if (cursor) params.set('cursor', cursor)
+	const [list, blocked, detail] = await Promise.all([
+		read<{ items: AdminSource[]; nextCursor: string | null }>(f, `/admin/sources?${params}`),
+		page === 'feeds' ? listTombstones(f) : [],
+		open ? read<AdminSourceDetail>(f, `/admin/sources/${encodeURIComponent(open)}`).catch(() => null) : null
+	])
+	const id = detail?.source.id ?? ''
+	const items = detail ? await listSourceItems(f, id) : null
+	const authors = detail?.group === 'instance' ? (await read<{ items: AdminSource[]; nextCursor: string | null }>(f, `/admin/sources/${id}/members?limit=100`)) : null
+	return {
+		page, q, cursor, list: list.items, nextCursor: list.nextCursor,
+		blocked: blocked.map((b) => ({ id: b.id, url: b.canonicalUrl, createdAt: b.createdAt })),
+		missing: open !== null && detail === null,
+		detail,
+		posts: (items?.items ?? []).slice(0, 20).map((i) => ({ id: i.logicalItemId, at: i.timelineSortAt, text: i.title || plaintext(i.excerpt).slice(0, 120) || '(no text)' })),
+		authors: authors?.items ?? [],
+		moreAuthors: authors?.nextCursor != null,
+		deleted: e.url.searchParams.has('deleted'),
+		// One id per rendered page: sending the same form twice replays the command.
+		commandId: crypto.randomUUID()
+	}
+}
+
+const VERBS = ['pause', 'resume', 'quarantine', 'allow', 'approve', 'reject', 'revoke', 'block', 'unblock'] as const
+
+async function post(f: typeof fetch, path: string, body: unknown): Promise<string | null> {
+	const res = await f(`${base()}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
+	if (res.ok) return null
+	const parsed = (await res.json().catch(() => ({}))) as { error?: string }
+	return parsed.error ?? `failed (${res.status})`
+}
+
+// Returns an error text, or null when it worked. The command id is per form and per
+// source, so one bulk submit is many commands that each replay on their own.
+function run(f: typeof fetch, id: string, verb: string, form: FormData): Promise<string | null> {
+	const commandId = `${String(form.get('commandId') ?? '')}:${id}`
+	const path = `/admin/sources/${encodeURIComponent(id)}`
+	if (verb === 'delete') return post(f, `${path}/delete`, { commandId, block: form.get('block') === '1' })
+	if (verb === 'mode') return post(f, `${path}/attribution-mode`, { commandId, category: 'operator_policy', attributionMode: String(form.get('attributionMode')) })
+	if (!(VERBS as readonly string[]).includes(verb)) return Promise.resolve('unknown action')
+	return post(f, `${path}/${verb}`, { commandId, category: 'operator_policy' })
+}
+
+export const sourceActions = (page: SourcePage) => ({
+	act: async (event: RequestEvent) => {
+		const form = await event.request.formData()
+		const verb = String(form.get('verb') ?? '')
+		const error = await run(fetcher(event), String(form.get('id') ?? ''), verb, form)
+		if (error) return fail(400, { error })
+		if (verb !== 'delete') return { done: true }
+		const params = new URLSearchParams({ deleted: '1' })
+		for (const k of ['q', 'cursor']) { const v = event.url.searchParams.get(k); if (v) params.set(k, v) }
+		const next = String(form.get('next') ?? '')
+		if (next) params.set('open', next)
+		throw redirect(303, `/admin/${page}?${params}`)
+	},
+	bulk: async (event: RequestEvent) => {
+		const form = await event.request.formData()
+		const f = fetcher(event)
+		const results: { name: string; error: string | null }[] = []
+		// One at a time: each delete is one long write in core.
+		for (const picked of form.getAll('pick').map(String)) {
+			const [id, ...name] = picked.split('|')
+			results.push({ name: name.join('|'), error: await run(f, id, String(form.get('verb') ?? ''), form) })
+		}
+		return { results }
+	},
+	connect: async (event: RequestEvent) => {
+		const form = await event.request.formData()
+		const error = await post(fetcher(event), '/admin/sources', { url: String(form.get('url') ?? '').trim(), attributionMode: 'aggregate', category: 'operator_policy', commandId: String(form.get('commandId') ?? '') })
+		return error ? fail(400, { error }) : { done: true }
+	},
+	refresh: async (event: RequestEvent) => {
+		const form = await event.request.formData()
+		const outcome = await refreshSource(fetcher(event), String(form.get('id') ?? ''), String(form.get('commandId') ?? ''))
+		if (outcome.kind === 'refused') return fail(400, { error: 'This source can’t be refreshed right now.' })
+		if (outcome.kind === 'conflict') return fail(409, { error: 'Already asked. Reload the page to refresh again.' })
+		return { done: true }
+	},
+	unblockAddress: async (event: RequestEvent) => {
+		const form = await event.request.formData()
+		const f = fetcher(event)
+		const results: { name: string; error: string | null }[] = []
+		for (const picked of form.getAll('pick').map(String)) {
+			const [id, ...url] = picked.split('|')
+			const r = await unblockTombstone(f, id, { commandId: `${String(form.get('commandId') ?? '')}:${id}`, category: 'operator_policy' })
+			results.push({ name: url.join('|'), error: r.kind === 'conflict' ? r.error : r.kind === 'unavailable' ? 'already unblocked' : null })
+		}
+		return { results }
+	}
+})
diff --git a/web/src/routes/admin/+layout.svelte b/web/src/routes/admin/+layout.svelte
index c7547de..a89eabc 100644
--- a/web/src/routes/admin/+layout.svelte
+++ b/web/src/routes/admin/+layout.svelte
@@ -7,4 +7,5 @@
 		{ href: '/admin', label: 'Overview' },
 		{ href: '/admin/review', label: data.waiting ? `Review (${data.waiting})` : 'Review' },
+		{ href: '/admin/instances', label: 'Instances' },
 		{ href: '/admin/feeds', label: 'Feeds' },
 		{ href: '/admin/users', label: 'Users' },
diff --git a/web/src/routes/admin/admin-lists.test.ts b/web/src/routes/admin/admin-lists.test.ts
new file mode 100644
index 0000000..39a33d5
--- /dev/null
+++ b/web/src/routes/admin/admin-lists.test.ts
@@ -0,0 +1,130 @@
+import { test, expect, vi } from 'vitest'
+import { render } from 'svelte/server'
+import { nextId, verbsFor, type AdminSource } from '$lib/admin-types'
+
+vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
+const feeds = await import('./feeds/+page.server.ts')
+const instances = await import('./instances/+page.server.ts')
+const users = await import('./users/+page.server.ts')
+const { default: Feeds } = await import('./feeds/+page.svelte')
+const { default: Users } = await import('./users/+page.svelte')
+
+const cookies = { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
+const src = (id: string, over: Partial<AdminSource> = {}): AdminSource => ({
+	source: { id, canonicalUrl: `https://${id}.test/f.xml`, attributionMode: 'single_publisher', createdAt: '' },
+	group: 'feed', status: 'active', name: `Name ${id}`, lastFetchedAt: null, federationStatus: 'none',
+	subscriptionCounts: { active: 1, pending: 0, pendingReview: 0 }, addedBy: [{ handle: 'anna', displayName: 'Anna' }], ...over
+})
+type Call = [string, RequestInit | undefined]
+function core(routes: Record<string, unknown>) {
+	const calls: Call[] = []
+	const fetch = vi.fn(async (url: string, init?: RequestInit) => {
+		const path = String(url).replace('http://localhost:8787', '')
+		calls.push([`${init?.method ?? 'GET'} ${path}`, init])
+		const hit = Object.entries(routes).find(([k]) => path.startsWith(k))
+		return hit ? new Response(JSON.stringify(hit[1])) : new Response('{"error":"nope"}', { status: 409 })
+	})
+	return { fetch, calls }
+}
+const load = (page: { load: unknown }, search: string, fetch: unknown) =>
+	(page.load as (e: unknown) => Promise<Record<string, unknown>>)({ fetch, url: new URL(`http://x/admin/p${search}`), cookies })
+const act = (page: { actions: unknown }, name: string, fields: [string, string][], fetch: unknown, search = '') =>
+	(page.actions as Record<string, (e: unknown) => Promise<unknown>>)[name]({
+		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), fetch, url: new URL(`http://x/admin/p${search}`), cookies
+	})
+const body = (c: Call) => JSON.parse(String(c[1]?.body))
+const items = { items: [{ logicalItemId: 'i1', timelineSortAt: '2026-01-01T00:00:00Z', title: null, excerpt: '<p>Buy <b>now</b></p>' }], nextCursor: null, conflictCount: 0 }
+const routes = (over: Partial<AdminSource> = {}, deletePreview: unknown = { posts: 2, followers: 1, authors: 0, keptAuthors: 0 }) => ({
+	'/admin/sources?': { items: [src('a'), src('b')], nextCursor: null }, '/admin/tombstones': { tombstones: [] },
+	'/admin/sources/a/items': items, '/admin/sources/a/members': { items: [], nextCursor: null }, '/admin/sources/a': { ...src('a', over), deletePreview }
+})
+
+test('an item offers an action or its way back, never both', () => {
+	const v = (over: Partial<AdminSource>) => verbsFor(src('a', over))
+	expect(v({})).toEqual(['pause', 'quarantine', 'block'])
+	expect(v({ status: 'paused' })).toEqual(['resume', 'quarantine', 'block'])
+	expect(v({ status: 'quarantined' })).toEqual(['allow', 'block'])
+	expect(v({ status: 'blocked', group: 'instance' })).toEqual(['unblock'])
+	expect(v({ status: 'pending', group: 'instance' })).toEqual(['approve', 'reject', 'block'])
+	expect(v({ group: 'instance', federationStatus: 'approved' })).toContain('revoke')
+	expect(v({ group: 'instance', status: 'revoked' })).toContain('reconnect')
+})
+
+test('after a delete the next item opens, else the one above', () => {
+	expect(nextId(['a', 'b', 'c'], 'b')).toBe('c')
+	expect(nextId(['a', 'b'], 'b')).toBe('a')
+	expect(nextId(['a'], 'a')).toBe('')
+})
+
+test('the feeds page lists, opens one item, and states what a delete takes, without JavaScript', async () => {
+	const { fetch } = core(routes())
+	const html = render(Feeds, { props: { data: (await load(feeds, '?open=a', fetch)) as never, form: null } }).body
+	expect(html).toContain('Delete this feed')
+	expect(html).toContain('2 posts')
+	expect(html).toContain('1 person follows')
+	expect(html).toContain('Buy now')
+	expect(html).toMatch(/name="next" value="b"/)
+	expect(html).toContain('value="b|Name b"')
+	expect(html).not.toMatch(/reap|purge|tombstone|orphan/i)
+})
+
+test('an author of a connected instance has no Delete', async () => {
+	const { fetch } = core(routes({ group: 'author' }, null))
+	const html = render(Feeds, { props: { data: (await load(feeds, '?open=a', fetch)) as never, form: null } }).body
+	expect(html).toContain('arrive with their instance')
+	expect(html).not.toContain('Delete this feed')
+})
+
+test('each page asks for its own group', async () => {
+	for (const [page, group] of [[feeds, 'feed'], [instances, 'instance']] as const) {
+		const { fetch, calls } = core(routes())
+		await load(page, '?q=x', fetch)
+		expect(calls[0][0]).toBe(`GET /admin/sources?filter=${group}&q=x`)
+	}
+})
+
+test('delete posts the block choice once and moves on, keeping the search', async () => {
+	const { fetch, calls } = core({ '/admin/sources/a/delete': {} })
+	const go = act(feeds, 'act', [['id', 'a'], ['verb', 'delete'], ['block', '1'], ['commandId', 'c'], ['next', 'b']], fetch, '?q=x')
+	await expect(go).rejects.toMatchObject({ status: 303, location: '/admin/feeds?deleted=1&q=x&open=b' })
+	expect(calls.map((c) => c[0])).toEqual(['POST /admin/sources/a/delete'])
+	expect(body(calls[0])).toEqual({ commandId: 'c:a', block: true })
+})
+
+test('an unknown verb never reaches core; a refusal shows core’s reason', async () => {
+	const { fetch, calls } = core({})
+	expect(await act(feeds, 'act', [['id', 'a'], ['verb', 'constructor']], fetch)).toMatchObject({ status: 400 })
+	expect(calls).toEqual([])
+	expect(await act(feeds, 'act', [['id', 'a'], ['verb', 'pause']], fetch)).toMatchObject({ status: 400, data: { error: 'nope' } })
+})
+
+test('ticked rows each get their own command and result', async () => {
+	const { fetch, calls } = core({ '/admin/sources/a/': {} })
+	const r = await act(feeds, 'bulk', [['pick', 'a|A'], ['pick', 'b|B|b'], ['verb', 'delete'], ['commandId', 'c']], fetch)
+	expect(r).toEqual({ results: [{ name: 'A', error: null }, { name: 'B|b', error: 'nope' }] })
+	expect(calls.map((c) => body(c).commandId)).toEqual(['c:a', 'c:b'])
+	expect(body(calls[0]).block).toBe(false)
+})
+
+const person = { id: 'u', handle: 'newguy', displayName: 'N', kind: 'local', emailVerified: true, createdAt: '2026-12-28T00:00:00Z', feedUrl: null, isGuest: false, isWaiting: true, banDomain: 'spam.test' }
+const people = { '/admin/people?': { items: [person], nextCursor: null }, '/admin/people/u': { person, email: 'n@spam.test', postCount: 3, posts: [], held: [], feedsGone: 5, otherFeeds: [{ id: 'f', name: 'F', followers: 2 }] } }
+
+test('the users page leaves “other feeds” unticked, and guests have no ban', async () => {
+	const { fetch } = core(people)
+	const data = await load(users, '?open=u', fetch)
+	const html = render(Users, { props: { data: data as never, form: null } }).body
+	expect(html).toContain('5 feeds only they follow will go too')
+	expect(html).toMatch(/<input type="checkbox" name="feeds" value="1"\s*\/?>/)
+	expect(html).toContain('Also delete the 1 other feed they added')
+	expect(html).toContain('Also block everyone at spam.test')
+	const guest = { ...data, detail: { ...(data.detail as object), email: null } }
+	expect(render(Users, { props: { data: guest as never, form: null } }).body).not.toContain('Delete and ban @')
+})
+
+test('deleting a user passes the ticked feeds; a ban that leaves someone active is reported', async () => {
+	const { fetch, calls } = core({ '/admin/people/u/ban': { removedSignUps: 0, stillActive: ['@twin'] }, '/admin/people/u': {} })
+	await expect(act(users, 'remove', [['id', 'u'], ['verb', 'delete'], ['feeds', '1']], fetch)).rejects.toMatchObject({ location: '/admin/users?deleted=1' })
+	expect(calls[0][0]).toBe('DELETE /admin/people/u?feeds=1')
+	expect(await act(users, 'remove', [['id', 'u'], ['verb', 'ban'], ['domain', '1']], fetch)).toMatchObject({ results: [{ note: expect.stringContaining('@twin') }] })
+	expect(body(calls[1])).toEqual({ domain: true, feeds: false })
+})
diff --git a/web/src/routes/admin/feeds/+page.server.ts b/web/src/routes/admin/feeds/+page.server.ts
new file mode 100644
index 0000000..8be2702
--- /dev/null
+++ b/web/src/routes/admin/feeds/+page.server.ts
@@ -0,0 +1,5 @@
+import { loadSources, sourceActions } from '$lib/server/admin-sources'
+import type { Actions, PageServerLoad } from './$types'
+
+export const load: PageServerLoad = (event) => loadSources(event, 'feeds')
+export const actions: Actions = sourceActions('feeds')
diff --git a/web/src/routes/admin/feeds/+page.svelte b/web/src/routes/admin/feeds/+page.svelte
new file mode 100644
index 0000000..4d6cce1
--- /dev/null
+++ b/web/src/routes/admin/feeds/+page.svelte
@@ -0,0 +1,9 @@
+<script lang="ts">
+	import SourceAdmin from '$lib/SourceAdmin.svelte'
+	import type { ActionData, PageData } from './$types'
+	let { data, form }: { data: PageData; form: ActionData } = $props()
+</script>
+
+<svelte:head><title>Admin — Feeds — RSC</title></svelte:head>
+
+<SourceAdmin {data} {form} />
diff --git a/web/src/routes/admin/instances/+page.server.ts b/web/src/routes/admin/instances/+page.server.ts
new file mode 100644
index 0000000..df85fb2
--- /dev/null
+++ b/web/src/routes/admin/instances/+page.server.ts
@@ -0,0 +1,5 @@
+import { loadSources, sourceActions } from '$lib/server/admin-sources'
+import type { Actions, PageServerLoad } from './$types'
+
+export const load: PageServerLoad = (event) => loadSources(event, 'instances')
+export const actions: Actions = sourceActions('instances')
diff --git a/web/src/routes/admin/instances/+page.svelte b/web/src/routes/admin/instances/+page.svelte
new file mode 100644
index 0000000..3673ec1
--- /dev/null
+++ b/web/src/routes/admin/instances/+page.svelte
@@ -0,0 +1,9 @@
+<script lang="ts">
+	import SourceAdmin from '$lib/SourceAdmin.svelte'
+	import type { ActionData, PageData } from './$types'
+	let { data, form }: { data: PageData; form: ActionData } = $props()
+</script>
+
+<svelte:head><title>Admin — Instances — RSC</title></svelte:head>
+
+<SourceAdmin {data} {form} />
diff --git a/web/src/routes/admin/sources/[sourceId]/+page.server.ts b/web/src/routes/admin/sources/[sourceId]/+page.server.ts
new file mode 100644
index 0000000..2cb376f
--- /dev/null
+++ b/web/src/routes/admin/sources/[sourceId]/+page.server.ts
@@ -0,0 +1,12 @@
+import { error, redirect } from '@sveltejs/kit'
+import { authedFetch, base, cookieHeader } from '$lib/server/session'
+import type { PageServerLoad } from './$types'
+
+// The old source page: its links live on in bookmarks and the run history.
+export const load: PageServerLoad = async ({ fetch, params, url, cookies }) => {
+	const id = encodeURIComponent(params.sourceId)
+	const res = await authedFetch(fetch, url.origin, cookieHeader(cookies))(`${base()}/admin/sources/${id}`)
+	if (!res.ok) throw error(404, 'Not found')
+	const { group } = (await res.json()) as { group: string }
+	throw redirect(307, `/admin/${group === 'feed' ? 'feeds' : 'instances'}?open=${id}`)
+}
diff --git a/web/src/routes/admin/users/+page.server.ts b/web/src/routes/admin/users/+page.server.ts
new file mode 100644
index 0000000..718cd42
--- /dev/null
+++ b/web/src/routes/admin/users/+page.server.ts
@@ -0,0 +1,50 @@
+import { fail, redirect } from '@sveltejs/kit'
+import { authedFetch, cookieHeader } from '$lib/server/session'
+import { listPeople, getPersonDetail, deletePerson, banPerson } from '$lib/api'
+import { plaintext } from '$lib/plaintext'
+import type { Actions, PageServerLoad, RequestEvent } from './$types'
+
+const fetcher = (e: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))
+const message = (err: unknown) => (err instanceof Error ? err.message : 'failed')
+
+export const load: PageServerLoad = async (event) => {
+	const f = fetcher(event)
+	const [q, cursor, open] = ['q', 'cursor', 'open'].map((k) => event.url.searchParams.get(k))
+	const [list, detail] = await Promise.all([listPeople(f, { q, cursor }), open ? getPersonDetail(f, open).catch(() => null) : null])
+	return {
+		q, cursor, list: list.items, nextCursor: list.nextCursor, missing: open !== null && detail === null,
+		detail: detail && { ...detail, posts: detail.posts.map((p) => ({ ...p, content: plaintext(p.content).slice(0, 120) || '(no text)' })) },
+		deleted: event.url.searchParams.has('deleted')
+	}
+}
+
+// verb: delete | ban. By id: a handle can be renamed between the page and the click.
+async function remove(f: typeof fetch, id: string, form: FormData): Promise<string | null> {
+	const feeds = form.get('feeds') === '1'
+	if (form.get('verb') !== 'ban') { await deletePerson(f, id, feeds); return null }
+	const r = await banPerson(f, id, form.get('domain') === '1', feeds)
+	return r.stillActive.length ? `Still active with a matching address: ${r.stillActive.join(', ')}` : null
+}
+
+export const actions: Actions = {
+	remove: async (event) => {
+		const form = await event.request.formData()
+		let note: string | null
+		try { note = await remove(fetcher(event), String(form.get('id') ?? ''), form) } catch (err) { return fail(400, { error: message(err) }) }
+		if (note) return { results: [{ name: 'Deleted and banned', note }] } // stay: the note must be read
+		const params = new URLSearchParams({ deleted: '1' })
+		for (const k of ['q', 'cursor']) { const v = event.url.searchParams.get(k); if (v) params.set(k, v) }
+		const next = String(form.get('next') ?? '')
+		if (next) params.set('open', next)
+		throw redirect(303, `/admin/users?${params}`)
+	},
+	bulk: async (event) => {
+		const form = await event.request.formData()
+		const results: { name: string; note: string }[] = []
+		for (const picked of form.getAll('pick').map(String)) {
+			const [id, name] = picked.split('|')
+			try { results.push({ name, note: (await remove(fetcher(event), id, form)) ?? 'deleted' }) } catch (err) { results.push({ name, note: message(err) }) }
+		}
+		return { results }
+	}
+}
diff --git a/web/src/routes/admin/users/+page.svelte b/web/src/routes/admin/users/+page.svelte
new file mode 100644
index 0000000..07d235f
--- /dev/null
+++ b/web/src/routes/admin/users/+page.svelte
@@ -0,0 +1,107 @@
+<script lang="ts">
+	import { enhance } from '$app/forms'
+	import RelativeTime from '$lib/RelativeTime.svelte'
+	import { count, here, nextId } from '$lib/admin-types'
+	import type { ActionData, PageData } from './$types'
+
+	let { data, form }: { data: PageData; form: ActionData } = $props()
+	const f = $derived(form as { error?: string; results?: { name: string; note: string }[] } | null)
+	const d = $derived(data.detail)
+	const qs = $derived(here(data, d?.person.id))
+	const link = (id: string) => `/admin/users?${here(data, id).slice(1)}`
+	const status = (p: { isGuest: boolean; isWaiting: boolean }) => [p.isGuest && 'guest', p.isWaiting && 'waiting'].filter(Boolean).join(' · ') || 'active'
+</script>
+
+<svelte:head><title>Admin — Users — RSC</title></svelte:head>
+
+{#snippet hidden()}
+	<input type="hidden" name="id" value={d?.person.id} />
+	<input type="hidden" name="next" value={nextId(data.list.map((p) => p.id), d?.person.id ?? '')} />
+{/snippet}
+{#snippet feedsBox()}
+	{#if d?.feedsGone}<p>{count(d.feedsGone, 'feed')} only they follow will go too.</p>{/if}
+	{#if d?.otherFeeds.length}<label><input type="checkbox" name="feeds" value="1" /> Also delete the {count(d.otherFeeds.length, 'other feed')} they added</label>{/if}
+{/snippet}
+
+{#if f?.error}<p class="error" role="alert">{f.error}</p>{/if}
+{#if data.deleted && !f}<p class="notice confirm" role="status">Deleted.</p>{/if}
+{#if f?.results}
+	<ul class="notice" role="status">{#each f.results as r, i (i)}<li>{r.name}: {r.note}</li>{:else}<li>Nothing was ticked.</li>{/each}</ul>
+{/if}
+
+<div class="admin-split" class:has-open={d}>
+	<section class="admin-list" aria-label="users">
+		<form method="GET" role="search">
+			<label class="label" for="q">Search users</label>
+			<input id="q" name="q" type="search" value={data.q ?? ''} />
+		</form>
+		<ul>
+			{#each data.list as p (p.id)}
+				<li class:open={p.id === d?.person.id}>
+					<label class="tick"><input type="checkbox" name="pick" form="bulk" value="{p.id}|@{p.handle}" /><span class="visually-hidden">Select @{p.handle}</span></label>
+					<a href={link(p.id)} aria-current={p.id === d?.person.id ? 'true' : undefined}>
+						<strong>@{p.handle}</strong>
+						<span>joined <RelativeTime datetime={p.createdAt} /> · <span class="label">{status(p)}</span></span>
+					</a>
+				</li>
+			{:else}
+				<li>{data.q ? 'Nobody matches.' : 'No users yet.'}</li>
+			{/each}
+		</ul>
+		{#if data.nextCursor}<a class="older" href="/admin/users?{here({ q: data.q, cursor: data.nextCursor }).slice(1)}">More users</a>{/if}
+		{#if data.list.length}
+			<form id="bulk" method="POST" action="?/bulk{qs}" use:enhance>
+				<details>
+					<summary>With the ticked users</summary>
+					<div class="ask">
+						<p>Delete them with their posts? This can't be undone.</p>
+						<button class="btn-danger" name="verb" value="delete">Delete ticked</button>
+						<button class="btn-danger" name="verb" value="ban">Delete and ban ticked</button>
+					</div>
+				</details>
+			</form>
+		{/if}
+	</section>
+
+	<section class="admin-item" aria-label="Details">
+		{#if d}
+			<a class="back label" href="/admin/users?{here(data).slice(1)}">← All users</a>
+			<p class="label">user · {status(d.person)}</p>
+			<h2>@{d.person.handle}</h2>
+			<p class="facts">{d.person.displayName} · {d.email ?? 'guest'}{d.email && !d.person.emailVerified ? ' (not verified)' : ''} · joined <RelativeTime datetime={d.person.createdAt} /></p>
+			{#key d.person.id}
+				<details class="delete">
+					<summary>Delete</summary>
+					<form class="ask" method="POST" action="?/remove{here(data)}" use:enhance>
+						{@render hidden()}
+						<p><strong>Delete @{d.person.handle} and {count(d.postCount, 'post')}?</strong> This can't be undone.</p>
+						{@render feedsBox()}
+						<button class="btn-danger" name="verb" value="delete">Delete user</button>
+					</form>
+				</details>
+				{#if d.email}
+					<!-- Its own form: Enter on a checkbox presses the form's first button. -->
+					<details class="delete">
+						<summary>Delete and ban</summary>
+						<form class="ask" method="POST" action="?/remove{here(data)}" use:enhance>
+							{@render hidden()}
+							<p><strong>Delete @{d.person.handle} and stop {d.email} from registering again?</strong> The delete can't be undone.</p>
+							{@render feedsBox()}
+							{#if d.person.banDomain}<label><input type="checkbox" name="domain" value="1" /> Also block everyone at {d.person.banDomain}</label>{/if}
+							<button class="btn-danger" name="verb" value="ban">Delete and ban</button>
+						</form>
+					</details>
+				{/if}
+			{/key}
+			{#if d.held.length}<p><a href="/admin/review">{count(d.held.length, 'post')} waiting for review</a></p>{/if}
+			{#if d.otherFeeds.length}
+				<h3 class="label">Feeds they added that would stay · {d.otherFeeds.length}</h3>
+				<ul class="rows">{#each d.otherFeeds as o (o.id)}<li><a href="/admin/feeds?open={o.id}">{o.name}</a><span>{count(o.followers, 'follower')}</span></li>{/each}</ul>
+			{/if}
+			<h3 class="label">Posts · {d.postCount}</h3>
+			<ul class="rows">{#each d.posts as p (p.id)}<li><a href="/post/{p.id}">{p.content}</a><RelativeTime datetime={p.createdAt} /></li>{:else}<li>None.</li>{/each}</ul>
+		{:else}
+			<p>{data.missing ? 'That user no longer exists.' : 'Choose a user from the list.'}</p>
+		{/if}
+	</section>
+</div>
diff --git a/web/src/routes/source-control-integration.test.ts b/web/src/routes/source-control-integration.test.ts
index e9f9f5d..18be423 100644
--- a/web/src/routes/source-control-integration.test.ts
+++ b/web/src/routes/source-control-integration.test.ts
@@ -102,11 +102,6 @@ test('all three pages switch together: subscribe, owner projection, unsubscribe,
 
 	// The admin page renders the source console on the same reading.
-	const adminData = (await admin.load(adminEvent(fetch) as never)) as { groups?: Array<{ key: string; rows: Array<{ id: string }> }> }
-	expect(adminData.groups?.map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
-		['federation', ['s1']],
-		['review', []],
-		['user', []],
-		['blocked', []]
-	])
+	const adminData = (await admin.load(adminEvent(fetch) as never)) as { list: Array<{ source: { id: string } }> }
+	expect(adminData.list.map((r) => r.source.id)).toEqual(['s1'])
 	expect(urlsOf(fetch).some((u) => u.includes('/admin/feeds'))).toBe(false)
 	// No page probes /capabilities any more — v2 is the only model, unconditionally.
````

---

### Task 3: Remove Reap and Purge; docs

Nothing calls them after Task 2. Tests that used Purge only to remove a source use `core/test/purge-helper.ts`. The automatic cleanup after the last unsubscribe stays, with its rules in `reapRefusal`.

- [ ] **Step 1: Apply**

```bash
sed -n '/^````diff task3$/,/^````$/p' docs/superpowers/plans/2026-12-28-admin-instances-feeds-users.md | sed '1d;$d' | git apply --index
```

- [ ] **Step 2: Check nothing still calls them, and run both suites**

```bash
git grep -nE "/reap'|/purge'|\.purgeSource\(|reapSourceFn" -- core/src web/src mcp/src
(cd core && npx vitest run && npx tsc --noEmit)
(cd web && env -u CORE_API_URL npx vitest run)
```
Expected: the grep prints nothing; all pass.

- [ ] **Step 3: Commit**

```bash
git commit -m "refactor(core): remove the reap and purge commands the old admin page used"
```

````diff task3
diff --git a/core/src/api/app.ts b/core/src/api/app.ts
index 902510c..32e1e10 100644
--- a/core/src/api/app.ts
+++ b/core/src/api/app.ts
@@ -14,5 +14,5 @@ import { decodeCursor, fingerprintRequest, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL
 import type { Cursor, SourceRepository, SourceTransitionAction } from '../domain/source-repository.ts'
 import type { SourceService } from '../domain/source-service.ts'
-import type { AttributionMode, AuditCategory, CommandEnvelope, User } from '../domain/types.ts'
+import type { AttributionMode, AuditCategory, User } from '../domain/types.ts'
 import type { FeedContext } from '../domain/feed.ts'
 import type { Service } from '../domain/service.ts'
@@ -510,29 +510,6 @@ export function createApp(deps: { service: Service; bus: EventBus; token: string
   })
 
-  // Task 2 (admin-governance-visibility): the operator override of
-  // reapSourceIfOrphaned's guard chain. Registered here, BEFORE the
-  // /admin/sources/:id/:action catch-all below, mirroring the existing
-  // mountLogicalRoutes /refresh and /purge precedent — otherwise :action='reap'
-  // would be swallowed as an invalid transition.
-  app.post('/admin/sources/:id/reap', jsonWrite, async (c) => {
-    const id = c.req.param('id') ?? ''
-    const body = await readJsonBody(c)
-    if (!body) return c.json({ error: 'body invalid' }, 400)
-    const { commandId, force } = body
-    if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
-    if (force !== undefined && typeof force !== 'boolean') return c.json({ error: 'force invalid' }, 400)
-    const actorId = c.get('coreUser').id
-    const command: CommandEnvelope = { actorScope: 'administrator', actorId, commandId, requestFingerprint: fingerprintRequest(['reap', id, actorId]) }
-    const result = await v2repo.reapSource({ command, sourceId: id, force: force === true, now: new Date().toISOString() })
-    if (result.kind === 'reaped') return c.json(result, 200)
-    if (result.kind === 'unknown') return c.json({ error: 'unknown source' }, 404)
-    if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
-    return c.json({ error: result.reason }, 409)
-  })
-
-  // Task 5 (instance-governed-members): same empty-not-404 posture as the two
-  // siblings above — a non-instance id (no approved federation relationship)
-  // is Task 2's F2 gate, applied inside listSourceMembers/sourceMemberCounts.
-  // Before the /admin/sources/:id/:action catch-all below, like /reap above.
+  // Before the /admin/sources/:id/:action catch-all below,
+  // which would answer 'action invalid' for it.
   app.post('/admin/sources/:id/delete', jsonWrite, async (c) => {
     const body = await readJsonBody(c)
@@ -548,4 +525,7 @@ export function createApp(deps: { service: Service; bus: EventBus; token: string
   })
 
+  // Task 5 (instance-governed-members): same empty-not-404 posture as the two
+  // siblings above — a non-instance id (no approved federation relationship)
+  // is Task 2's F2 gate, applied inside listSourceMembers/sourceMemberCounts.
   app.get('/admin/sources/:id/members', async (c) => {
     const args = pageArgs(c)
diff --git a/core/src/api/logical-routes/write.ts b/core/src/api/logical-routes/write.ts
index 070ee77..0f301f8 100644
--- a/core/src/api/logical-routes/write.ts
+++ b/core/src/api/logical-routes/write.ts
@@ -27,5 +27,5 @@ export type OpsStore = Pick<LogicalStore,
   'checkAcquisitionCommand' | 'getAdminItemDetail' | 'getRun' | 'getRunProjection'
   | 'hideItem' | 'ledgerRefusal' | 'listItemAudit' | 'listJobs' | 'listRuns'
-  | 'listSourceItems' | 'listTombstones' | 'purgeSource' | 'recordHealth'
+  | 'listSourceItems' | 'listTombstones' | 'recordHealth'
   | 'restoreItem' | 'unblockTombstone'>
 
@@ -44,5 +44,4 @@ const ITEM_UNAVAILABLE = { model: MODEL, error: 'item unavailable' }
 const LOCAL_ORIGIN = { model: MODEL, error: 'local origin' }
 const NOT_APPLICABLE = { model: MODEL, error: 'not applicable' }
-const NOT_BLOCKED = { model: MODEL, error: 'source not blocked' }
 
 // isAuditCategory (the eight administrator-selectable values of the NINE-value
@@ -218,19 +217,4 @@ export function mountLogicalRoutes(app: Hono, deps: Omit<LogicalRouteDeps, 'stor
   })
 
-  app.post('/admin/sources/:sourceId/purge', jsonWrite, async (c) => {
-    const sourceId = c.req.param('sourceId') ?? ''
-    const b = await readModBody(c)
-    if (b instanceof Response) return b
-    const actorId = c.get('coreUser').id
-    const command: CommandEnvelope = { actorScope: 'administrator', actorId, commandId: b.commandId, requestFingerprint: fingerprintRequest(['purge', sourceId, actorId, b.category]) }
-    const result = store.purgeSource({ command, sourceId, category: b.category, note: b.note, now: now() })
-    switch (result.kind) {
-      case 'purged': return c.json({ model: MODEL, ...result }, 200)
-      case 'unknown': return c.json(ITEM_UNAVAILABLE, 404)
-      case 'not_blocked': return c.json(NOT_BLOCKED, 409)
-      case 'conflict': return c.json(IDEMPOTENCY_CONFLICT, 409)
-    }
-  })
-
   app.post('/admin/tombstones/:tombstoneId/unblock', jsonWrite, async (c) => {
     const tombstoneId = c.req.param('tombstoneId') ?? ''
diff --git a/core/src/domain/source-repository.ts b/core/src/domain/source-repository.ts
index d185185..d70183e 100644
--- a/core/src/domain/source-repository.ts
+++ b/core/src/domain/source-repository.ts
@@ -145,10 +145,4 @@ export interface SourceRepository {
   removeSources(ids: string[], actorId: string, now: string): void
 
-  // Task 2 (admin-governance-visibility): the operator override of
-  // reapSourceIfOrphaned's guard chain. force can lift the admin_retained and
-  // source_audit_v2 holds (and, only when explicit, the verified-origin
-  // evidence hold); it never lifts subscriber/governance/federation.
-  reapSource(input: { command: CommandEnvelope; sourceId: string; force: boolean; now: string }): Promise<ReapCommandResult>
-
   // Two more ledger-backed BEGIN IMMEDIATE transactions (Task 6). Each writes
   // exactly one audit row and one ledger row on success; a conflict writes
@@ -254,17 +248,4 @@ export function checkCommand<T>(tx: Db, command: CommandEnvelope): LedgerCheck<T
 // appends ONE journal reset only when an ordinary item was actually affected.
 export type ReapResult = { kind: 'reaped' } | { kind: 'refused'; reason: 'has_subscribers' | 'not_allowed' | 'federated' | 'instance_member' | 'admin_retained' | 'audit_history' | 'verified_origin_evidence' }
-// The command-layer outcome adds the two idempotency-ledger cases (source
-// not found, replayed command fingerprint mismatch) that only apply once
-// reapSource is wrapped behind checkCommand/storeCommand in sqlite.ts —
-// reapSource itself (the raw guard chain below) only ever returns ReapResult.
-export type ReapCommandResult = ReapResult | { kind: 'unknown' } | { kind: 'conflict' }
-
-// The full operator-reap command (Task 2, admin-governance-visibility): every
-// guard reapSourceIfOrphaned always enforced, PLUS an operator override for
-// the two guards auto-reap has no way to bypass (source_audit_v2 row,
-// admin_retained). governance/subscription/federation stay always-enforced
-// regardless of force; admin_retained, source_audit_v2, and verified-origin
-// evidence are each gated on `!opts.force` — force must be explicit to lift
-// any of them, never silent.
 // A source whose feed has NEVER once been fetched successfully and has failed
 // repeatedly is a dead reference, not a live source. Both retention guards in
@@ -286,5 +267,5 @@ export function isDeadSource(tx: Db, sourceId: string): boolean {
 // Why the automatic cleanup would keep this source, or null when it would remove it.
 // `leavingOwnerId` asks as if that person had already unsubscribed.
-export function reapRefusal(tx: Db, sourceId: string, leavingOwnerId = '', force = false): (ReapResult & { kind: 'refused' })['reason'] | null {
+export function reapRefusal(tx: Db, sourceId: string, leavingOwnerId = ''): (ReapResult & { kind: 'refused' })['reason'] | null {
   const { n } = tx.prepare(`SELECT COUNT(*) AS n FROM source_subscriptions_v2 WHERE source_id = ? AND owner_id <> ?`).get(sourceId, leavingOwnerId) as { n: number }
   if (n > 0) return 'has_subscribers'
@@ -296,25 +277,24 @@ export function reapRefusal(tx: Db, sourceId: string, leavingOwnerId = '', force
   // gating reap on the claim alone (verified_origin_evidence, below) let a
   // still-governed member get auto-reaped the moment its claim lapsed. Check
-  // membership directly instead — force is still the only way past it.
+  // membership directly instead.
   // `dead` narrows the two evidence-retention guards below (NOT the subscriber,
   // federation, admin_retained or audit_history guards — those record a human
   // decision, which a broken feed does not undo).
   const dead = isDeadSource(tx, sourceId)
-  if (!force && !dead && source.provenance === 'origin_verification' && approvedInstanceFor(tx, source.canonical_url) !== null) {
+  if (!dead && source.provenance === 'origin_verification' && approvedInstanceFor(tx, source.canonical_url) !== null) {
     return 'instance_member'
   }
-  if (!force && source.admin_retained !== 0) return 'admin_retained'
-  if (!force && tx.prepare(`SELECT 1 FROM source_audit_v2 WHERE source_id = ? LIMIT 1`).get(sourceId)) return 'audit_history'
+  if (source.admin_retained !== 0) return 'admin_retained'
+  if (tx.prepare(`SELECT 1 FROM source_audit_v2 WHERE source_id = ? LIMIT 1`).get(sourceId)) return 'audit_history'
   // Verification-evidence retention guard (spec §2.4/§7): a source whose
   // deliveries are CURRENT verification evidence for any logical item — i.e. they
-  // back a verified_origin publisher claim — is never removed UNLESS force is
-  // explicitly set (this is the one guard force CAN lift, but never silently).
+  // back a verified_origin publisher claim — is never removed by the cleanup.
   const hasVerifiedOrigin = tx.prepare(`SELECT 1 FROM publisher_claims_v2 WHERE source_id = ? AND evidence_level = 'verified_origin' LIMIT 1`).get(sourceId)
-  if (hasVerifiedOrigin && !force && !dead) return 'verified_origin_evidence'
+  if (hasVerifiedOrigin && !dead) return 'verified_origin_evidence'
   return null
 }
 
-export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, now: string = new Date().toISOString()): ReapResult {
-  const reason = reapRefusal(tx, sourceId, '', opts.force)
+export function reapSource(tx: Db, sourceId: string, now: string = new Date().toISOString()): ReapResult {
+  const reason = reapRefusal(tx, sourceId)
   if (reason) return { kind: 'refused', reason }
   // Evidence-aware cleanup: remove the source's evidence under the shared step-4
@@ -326,10 +306,8 @@ export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, n
 }
 
-// Auto-reap (unsubscribe, account deletion): every guard enforced, force
-// never available. reapSource's own admin_retained/audit_history/
-// verified-origin checks, all gated on `!opts.force`, produce byte-for-byte
-// the same refusals this function always had when called with force: false.
+// Unsubscribe and account deletion. An admin's Delete asks none of this
+// (logical/delete-source.ts).
 export function reapSourceIfOrphaned(tx: Db, sourceId: string, now: string = new Date().toISOString()): boolean {
-  return reapSource(tx, sourceId, { force: false }, now).kind === 'reaped'
+  return reapSource(tx, sourceId, now).kind === 'reaped'
 }
 
diff --git a/core/src/logical/store.ts b/core/src/logical/store.ts
index 0aadba0..60a4ad8 100644
--- a/core/src/logical/store.ts
+++ b/core/src/logical/store.ts
@@ -33,6 +33,6 @@ import type { ModerationCommandInput, ItemModerationResult } from './types.ts'
 import { claimFanout, processFanoutBatch } from './fanout.ts'
 import type { FanoutClaim, FanoutBatchResult } from './fanout.ts'
-import { purgeSource, isTombstoned, unblockTombstone } from './tombstones.ts'
-import type { PurgeCommandInput, PurgeResult, UnblockCommandInput, UnblockResult } from './tombstones.ts'
+import { isTombstoned, unblockTombstone } from './tombstones.ts'
+import type { UnblockCommandInput, UnblockResult } from './tombstones.ts'
 import { deriveRoot as adminDeriveRoot } from './roots.ts'
 
@@ -539,13 +539,5 @@ export function createLogicalStore(db: DatabaseContext) {
 
     // --- purge + tombstones (Task 6, spec §5) -----------------------------
-    // purgeSource is ONE ledger-backed BEGIN IMMEDIATE write: the tombstone +
-    // alias copy, the FK-ordered evidence deletion, per-item reselect/delete/
-    // tombstone, and exactly one journal reset commit atomically.
-    // tombstones.ts removeSourceEvidence is the shared step-4 helper (Task 7's
-    // cleanup calls it directly inside its own write);
     // isTombstoned is the resolution guard (Task 7's first caller).
-    purgeSource(input: PurgeCommandInput): PurgeResult {
-      return db.write((tx) => purgeSource(tx, input))
-    },
     isTombstoned(url: string): boolean {
       return db.read((tx) => isTombstoned(tx, url))
diff --git a/core/src/logical/tombstones.ts b/core/src/logical/tombstones.ts
index ac402bb..290ae5b 100644
--- a/core/src/logical/tombstones.ts
+++ b/core/src/logical/tombstones.ts
@@ -3,5 +3,4 @@ import type { ReadTx, WriteTx } from './database.ts'
 import type { CommandEnvelope, AuditCategory } from '../domain/types.ts'
 import { checkCommand, storeCommand } from '../domain/source-repository.ts'
-import { appendJournal } from './journal.ts'
 import { projectItem } from './projector.ts'
 import { applySelectionHints } from './reconcile.ts'
@@ -21,9 +20,4 @@ import type { ProjectionViewer } from './types.ts'
 // --- purge command types (owned here; types.ts is off this task's staged set,
 //     mirroring fanout.ts owning FanoutClaim — plan File map names them) -------
-export interface PurgeCommandInput { command: CommandEnvelope; sourceId: string; category: AuditCategory; note: string | null; now: string }
-export type PurgeResult =
-  | { kind: 'purged'; tombstoneId: string }
-  | { kind: 'unknown' | 'not_blocked' | 'conflict' }
-
 // Unblock command types (owned here alongside purge; types.ts is off this task's
 // staged set — same fanout.ts precedent). The success result carries the audit
@@ -339,32 +333,4 @@ export function trimSourceToCap(tx: WriteTx, input: { sourceId: string; maxCount
 }
 
-// The purge command (spec §5.2): one ledger-backed transaction. A non-blocked or
-// unknown source refuses without writing anything (the guard runs before the
-// tombstone). The single reset is the uniform barrier — block already made this
-// evidence ineligible, so purge changes no ordinary visibility.
-export function purgeSource(tx: WriteTx, input: PurgeCommandInput): PurgeResult {
-  const check = checkCommand<PurgeResult>(tx, input.command)
-  if (check.kind === 'replay') return check.result
-  if (check.kind === 'conflict') return { kind: 'conflict' }
-
-  const result = decide(tx, input)
-  storeCommand(tx, input.command, result, input.now) // durable: an identical retry replays this
-  return result
-}
-
-function decide(tx: WriteTx, input: PurgeCommandInput): PurgeResult {
-  const src = tx.prepare(`SELECT canonical_url, governance FROM remote_sources_v2 WHERE id = ?`).get(input.sourceId) as { canonical_url: string; governance: string } | undefined
-  if (!src) return { kind: 'unknown' }
-  if (src.governance !== 'blocked') return { kind: 'not_blocked' }
-
-  const tombstoneId = writePurgeTombstone(tx, {
-    sourceId: input.sourceId, canonicalUrl: src.canonical_url, category: input.category,
-    note: input.note, actorId: input.command.actorId, now: input.now,
-  })
-  removeSourceEvidence(tx, { sourceId: input.sourceId, now: input.now })
-  appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, input.now)
-  return { kind: 'purged', tombstoneId }
-}
-
 // Source resolution (subscribe, OPML, federation, every redirect hop) checks
 // tombstones AND tombstone aliases and returns the generic unavailable result
diff --git a/core/src/storage/source-sqlite.ts b/core/src/storage/source-sqlite.ts
index da49e72..a4cb61a 100644
--- a/core/src/storage/source-sqlite.ts
+++ b/core/src/storage/source-sqlite.ts
@@ -3,6 +3,6 @@ import { randomUUID, createHash } from 'node:crypto'
 import type { User, PushProtocol } from '../domain/types.ts'
 import type { RemoteSource, SourceSubscription, SourceAuditEvent, Page, SourceSummary, SourceStatus, SourceDetail, PushSummary, FederationStatus, OwnerSourceFollow, PublicLocalFollow, PublicSourceFollow, PublicFollowingEntry, OwnerFollowingView, CommandEnvelope, AttributionMode, AuditCategory, FederationRelationship, SourceTransitionResult, SourceSubscriptionState, SourceGovernance, SourceOperation } from '../domain/types.ts'
-import type { SourceFilter, SourceRepository, Cursor, SubscribeResult, ImportSourcesResult, UnsubscribeResult, EstablishFederationResult, SourceTransitionAction, SourceAxes, ReapCommandResult } from '../domain/source-repository.ts'
-import { clampLimit, splitPage, checkCommand, storeCommand, reapSourceIfOrphaned, reapRefusal, reapSource as reapSourceFn, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../domain/source-repository.ts'
+import type { SourceFilter, SourceRepository, Cursor, SubscribeResult, ImportSourcesResult, UnsubscribeResult, EstablishFederationResult, SourceTransitionAction, SourceAxes } from '../domain/source-repository.ts'
+import { clampLimit, splitPage, checkCommand, storeCommand, reapSourceIfOrphaned, reapRefusal, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../domain/source-repository.ts'
 import { appendJournal } from '../logical/journal.ts'
 import { scheduleFanout } from '../logical/fanout.ts'
@@ -767,29 +767,4 @@ export class SqliteSourceRepository implements SourceRepository {
   }
 
-  // Task 2 (admin-governance-visibility): the operator override of
-  // reapSourceIfOrphaned. Same ledger-backed BEGIN IMMEDIATE shape as every
-  // other command here; the guard chain itself lives in reapSource (shared
-  // domain function) — this method only wraps it with the command ledger and
-  // the unknown-source 404 case.
-  async reapSource(input: { command: CommandEnvelope; sourceId: string; force: boolean; now: string }): Promise<ReapCommandResult> {
-    const raw = this.raw
-    return raw.transaction(() => {
-      const check = checkCommand<ReapCommandResult>(raw, input.command)
-      if (check.kind === 'replay') return check.result
-      if (check.kind === 'conflict') return { kind: 'conflict' as const }
-      if (!raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(input.sourceId)) {
-        const result = { kind: 'unknown' as const }
-        storeCommand(raw, input.command, result, input.now)
-        return result
-      }
-      const outcome = reapSourceFn(raw, input.sourceId, { force: input.force }, input.now)
-      // Only a 'reaped' outcome is ledgered — like every sibling admin command,
-      // a refusal writes nothing so a retry with the same commandId
-      // re-evaluates against live state instead of replaying a stale refusal.
-      if (outcome.kind === 'reaped') storeCommand(raw, input.command, outcome, input.now)
-      return outcome
-    }).immediate()
-  }
-
   // Task 6, audited administrator commands. Both follow the same shape as every
   // mutation above — one BEGIN IMMEDIATE transaction: ledger check, resolve,
diff --git a/core/test/feed.test.ts b/core/test/feed.test.ts
index 555bd12..b47e8fc 100644
--- a/core/test/feed.test.ts
+++ b/core/test/feed.test.ts
@@ -1,2 +1,3 @@
+import { purge } from './purge-helper.ts'
 import { test, expect } from 'vitest'
 import { createSqliteRepository } from '../src/storage/sqlite.ts'
@@ -10,5 +11,5 @@ import { createApp } from '../src/api/app.ts'
 import { parseFeedWithMeta } from '../src/domain/ingest.ts'
 import type { FeedContext } from '../src/domain/feed.ts'
-import type { Post, CommandEnvelope } from '../src/domain/types.ts'
+import type { Post} from '../src/domain/types.ts'
 import { renderFirehoseRss, injectSourceComments, localGuid, renderRssFeed } from '../src/domain/feed.ts'
 import { dto } from './dto-helper.ts'
@@ -884,9 +885,5 @@ test('the identity-key fallback rung fires on its ONE real trigger (governance r
   // So the identity-key rung has exactly ONE reachable production trigger:
   // governance revoked (above). Pinning both outcomes so the distinction survives.
-  const env: CommandEnvelope = {
-    actorScope: 'administrator', actorId: 'admin-1', commandId: 'purge-gov-1',
-    requestFingerprint: createHash('sha256').update(JSON.stringify(['purge', parentSource])).digest('hex'),
-  }
-  expect(store.purgeSource({ command: env, sourceId: parentSource, category: 'abuse', note: null, now: NOW }).kind).toBe('purged')
+  purge(repo.raw, parentSource, { now: NOW })
   expect(repo.raw.prepare(`SELECT COUNT(*) AS n FROM logical_identity_keys_v2 WHERE logical_item_id = ?`).get(parentId)).toEqual({ n: 0 }) // ALL keys, not just delivery
   expect(await refOfChild()).toBe('https://elsewhere.example/notes/gov-parent') // the child's own cited ref, via #3
diff --git a/core/test/instance-member-reap.test.ts b/core/test/instance-member-reap.test.ts
index 2ef924b..7b9fbf9 100644
--- a/core/test/instance-member-reap.test.ts
+++ b/core/test/instance-member-reap.test.ts
@@ -34,5 +34,5 @@ function approveFederation(raw: Raw, sourceId: string): void {
 }
 
-test('reapSource refuses an instance-governed member with no verified_origin claim, force still reaps, and revoking the instance restores ordinary reap', async () => {
+test('reapSource refuses an instance-governed member with no verified_origin claim', async () => {
   const { raw } = await fresh()
   seedSource(raw, { id: 'inst', url: 'https://rss.chat/hub.xml', provenance: 'admin_federation' })
@@ -40,9 +40,6 @@ test('reapSource refuses an instance-governed member with no verified_origin cla
   seedSource(raw, { id: 'member', url: 'https://rss.chat/users/a.xml' }) // origin_verification, in prefix range, no claim
 
-  const refused = reapSource(raw, 'member', { force: false }, NOW)
+  const refused = reapSource(raw, 'member', NOW)
   expect(refused).toEqual({ kind: 'refused', reason: 'instance_member' })
-
-  const forced = reapSource(raw, 'member', { force: true }, NOW)
-  expect(forced).toEqual({ kind: 'reaped' })
 })
 
@@ -55,5 +52,5 @@ test('revoking the instance (deleting its federation_relationships_v2 row) resto
   raw.prepare(`DELETE FROM federation_relationships_v2 WHERE source_id = ?`).run('inst')
 
-  const result = reapSource(raw, 'member', { force: false }, NOW)
+  const result = reapSource(raw, 'member', NOW)
   expect(result).toEqual({ kind: 'reaped' })
 })
@@ -63,5 +60,5 @@ test('an ordinary orphan (opml provenance, no instance covers it) is still reape
   seedSource(raw, { id: 'orphan', url: 'https://standalone.test/feed.xml', provenance: 'opml' })
 
-  const result = reapSource(raw, 'orphan', { force: false }, NOW)
+  const result = reapSource(raw, 'orphan', NOW)
   expect(result).toEqual({ kind: 'reaped' })
 })
@@ -75,5 +72,5 @@ test('a row that is itself approved-federated is refused federated, not instance
   approveFederation(raw, 'self-fed')
 
-  const result = reapSource(raw, 'self-fed', { force: false }, NOW)
+  const result = reapSource(raw, 'self-fed', NOW)
   expect(result).toEqual({ kind: 'refused', reason: 'federated' })
 })
@@ -111,5 +108,5 @@ test('reapSource and retentionFor agree on the same instance-member fixture (dri
   seedSource(raw, { id: 'member', url: 'https://rss.chat/users/a.xml' }) // origin_verification, no verified_origin claim
 
-  const refused = reapSource(raw, 'member', { force: false }, NOW)
+  const refused = reapSource(raw, 'member', NOW)
   expect(refused).toEqual({ kind: 'refused', reason: 'instance_member' })
 
diff --git a/core/test/logical-journal-effects.test.ts b/core/test/logical-journal-effects.test.ts
index 5cd1239..e935f4b 100644
--- a/core/test/logical-journal-effects.test.ts
+++ b/core/test/logical-journal-effects.test.ts
@@ -2,4 +2,5 @@ import { test, expect } from 'vitest'
 import { randomUUID, createHash } from 'node:crypto'
 import Database from 'better-sqlite3'
+import { purge } from './purge-helper.ts'
 import { createSqliteRepository } from '../src/storage/sqlite.ts'
 import { createDatabaseContext } from '../src/logical/database.ts'
@@ -192,6 +193,4 @@ test.each(ROWS)('§6 journal effect: $name', async ({ run, expected }) => {
 // Purge's §6 effect is exactly ONE reset (spec §6). A reset row carries a NULL
 // logical_item_id, so it is asserted against the whole journal, not per-item.
-const purgeCmd = (store: Store, sourceId: string, commandId: string, category: AuditCategory = 'abuse') =>
-  store.purgeSource({ command: env(commandId, fp(['purge', sourceId, ADMIN, category])), sourceId, category, note: null, now: NOW })
 const allKindsSince = (raw: Raw, sinceSeq: number): string[] =>
   (raw.prepare(`SELECT kind FROM logical_journal_v2 WHERE sequence > ? ORDER BY sequence`).all(sinceSeq) as { kind: string }[]).map((r) => r.kind)
@@ -202,5 +201,5 @@ test('§6 journal effect: purge → one reset', async () => {
   raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 's1'`).run()
   const before = highWater(raw)
-  expect(purgeCmd(store, 's1', 'c1').kind).toBe('purged')
+  purge(raw, 's1')
   expect(allKindsSince(raw, before)).toEqual(['reset'])
 })
diff --git a/core/test/logical-purge.test.ts b/core/test/logical-purge.test.ts
index b92d76f..f2b11b4 100644
--- a/core/test/logical-purge.test.ts
+++ b/core/test/logical-purge.test.ts
@@ -1,4 +1,3 @@
 import { test, expect } from 'vitest'
-import { createHash } from 'node:crypto'
 import Database from 'better-sqlite3'
 import { createSqliteRepository } from '../src/storage/sqlite.ts'
@@ -11,6 +10,6 @@ import {
 } from '../src/logical/tombstones.ts'
 import { resolveInitialParent } from '../src/logical/threading.ts'
+import { purge } from './purge-helper.ts'
 import { projectItem } from '../src/logical/projector.ts'
-import type { CommandEnvelope, AuditCategory } from '../src/domain/types.ts'
 import type { LookupFn } from '../src/domain/push-guard.ts'
 import type { ProjectionViewer } from '../src/logical/types.ts'
@@ -38,10 +37,4 @@ type Store = Awaited<ReturnType<typeof fresh>>['store']
 const count = (raw: Raw, table: string, where = '', ...args: unknown[]): number =>
   (raw.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get(...args) as { n: number }).n
-const fp = (parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
-const env = (commandId: string, requestFingerprint: string): CommandEnvelope =>
-  ({ actorScope: 'administrator', actorId: ADMIN, commandId, requestFingerprint })
-const purge = (store: Store, sourceId: string, commandId: string, category: AuditCategory = 'abuse') =>
-  store.purgeSource({ command: env(commandId, fp(['purge', sourceId, ADMIN, category])), sourceId, category, note: null, now: NOW })
-
 function seedSource(raw: Raw, id: string, url: string, governance = 'allowed', mode = 'single_publisher'): void {
   raw.prepare(
@@ -105,28 +98,4 @@ test('deleteObservationVersions removes a version and every FK-RESTRICT child',
 // ---- command matrix ---------------------------------------------------------
 
-test('purge of an unknown source is unknown', async () => {
-  const { store } = await fresh()
-  expect(purge(store, 'nope', 'c1')).toEqual({ kind: 'unknown' })
-})
-
-test('purge of a non-blocked source is not_blocked', async () => {
-  const { raw, store } = await fresh()
-  seedSource(raw, 's1', 'https://a.test/f', 'allowed')
-  expect(purge(store, 's1', 'c1')).toEqual({ kind: 'not_blocked' })
-  seedSource(raw, 's2', 'https://b.test/f', 'quarantined')
-  expect(purge(store, 's2', 'c2')).toEqual({ kind: 'not_blocked' })
-})
-
-test('an identical purge retry replays the stored result; a varied fingerprint conflicts', async () => {
-  const { raw, store } = await fresh()
-  seedSource(raw, 's1', 'https://a.test/f', 'blocked')
-  const first = purge(store, 's1', 'c1', 'abuse')
-  expect(first.kind).toBe('purged')
-  expect(purge(store, 's1', 'c1', 'abuse')).toEqual(first) // identical replay
-  expect(purge(store, 's1', 'c1', 'spam')).toEqual({ kind: 'conflict' }) // changed category, reused id
-})
-
-// ---- the one atomic transaction ---------------------------------------------
-
 test('purging a blocked source writes the tombstone and deletes all its evidence and the source row', async () => {
   const { raw, db, store } = await fresh()
@@ -135,7 +104,5 @@ test('purging a blocked source writes the tombstone and deletes all its evidence
   const before = resetCount(raw)
 
-  const res = purge(store, 's1', 'c1')
-  expect(res.kind).toBe('purged')
-  const tid = (res as { tombstoneId: string }).tombstoneId
+  const tid = purge(raw, 's1')
   const tomb = raw.prepare(`SELECT canonical_url, action, category, actor_id FROM blocked_source_tombstones_v2 WHERE id = ?`).get(tid) as { canonical_url: string; action: string; category: string; actor_id: string }
   expect(tomb).toMatchObject({ canonical_url: 'https://a.test/f', action: 'purge', category: 'abuse', actor_id: ADMIN })
@@ -158,6 +125,5 @@ test('one tombstone alias is written per source_aliases_v2 row, copied before th
   block(raw, 's1')
 
-  const res = purge(store, 's1', 'c1')
-  const tid = (res as { tombstoneId: string }).tombstoneId
+  const tid = purge(raw, 's1')
   const aliases = (raw.prepare(`SELECT url FROM tombstone_aliases_v2 WHERE tombstone_id = ? ORDER BY url`).all(tid) as { url: string }[]).map((r) => r.url)
   expect(aliases).toEqual(['https://a.test/alias-1', 'https://a.test/alias-2'])
@@ -194,5 +160,5 @@ test('an item still supported by another source reselects and stays visible', as
   block(raw, 's1')
 
-  expect(purge(store, 's1', 'c1').kind).toBe('purged')
+  purge(raw, 's1')
   expect(count(raw, 'logical_items_v2', 'WHERE id = ?', id)).toBe(1) // survives
   const dto = db.read((tx) => projectItem(tx, id, ANON))
@@ -211,5 +177,5 @@ test('an unsupported ancestor referenced by a surviving descendant becomes a str
   block(raw, 's1')
 
-  expect(purge(store, 's1', 'c1').kind).toBe('purged')
+  purge(raw, 's1')
   const rootRow = raw.prepare(`SELECT structural_tombstone, selected_delivery_id, selected_publisher_id, parent_logical_item_id, timeline_sort_at FROM logical_items_v2 WHERE id = ?`).get(root) as { structural_tombstone: number; selected_delivery_id: string | null; selected_publisher_id: string | null; parent_logical_item_id: string | null; timeline_sort_at: string }
   expect(rootRow.structural_tombstone).toBe(1)
@@ -237,5 +203,5 @@ test('a structural tombstone is not a valid reply/adoption target', async () =>
   setParent(raw, reply, root)
   block(raw, 's1')
-  purge(store, 's1', 'c1')
+  purge(raw, 's1')
   // the tombstone kept its /root permalink? no — identity keys are stripped, so
   // resolving that permalink finds no owner (never adopts the tombstone).
@@ -254,5 +220,5 @@ test('purge sweeps a structural-tombstone ancestor whose last descendant it also
   setParent(raw, reply, root)
   block(raw, 's1')
-  purge(store, 's1', 'c1')
+  purge(raw, 's1')
   // reply (leaf, unsupported) deleted; root (its only child gone) swept — both gone
   expect(count(raw, 'logical_items_v2')).toBe(0)
@@ -267,5 +233,5 @@ test('purge sweeps a pre-existing structural tombstone orphaned by the deletion'
   setParent(raw, child, 'T')
   block(raw, 's1')
-  purge(store, 's1', 'c1')
+  purge(raw, 's1')
   expect(count(raw, 'logical_items_v2', 'WHERE id = ?', 'T')).toBe(0) // swept
   expect(count(raw, 'logical_items_v2', 'WHERE id = ?', child)).toBe(0)
@@ -290,5 +256,5 @@ test('a structural tombstone is swept but a deleted_local marker keeps its ancho
   const rid = await makeItem(db, raw, store, 's1', 'https://a.test/f', 'https://a.test/r')
   block(raw, 's1')
-  purge(store, 's1', 'c1')
+  purge(raw, 's1')
   expect(count(raw, 'logical_items_v2', 'WHERE id = ?', rid)).toBe(0)
 })
diff --git a/core/test/logical-review-api.test.ts b/core/test/logical-review-api.test.ts
index ac2aaac..9f91e64 100644
--- a/core/test/logical-review-api.test.ts
+++ b/core/test/logical-review-api.test.ts
@@ -119,10 +119,8 @@ test('POST hide: applied 200 with model, one mutation + one audit record across
 })
 
-test('POST hide/restore/purge/unblock: the full disposition map (404 neutral / distinct 409 bodies)', async () => {
+test('POST hide/restore/unblock: the full disposition map (404 neutral / distinct 409 bodies)', async () => {
   const { app, repo, raw } = await makeApp()
   const cookie = await registeredSession(app, 'boss@x.test', repo)
   seedRemoteItem(raw, 'li-1')
-  seedSource(raw, 's-allowed', 'https://feed.test/allowed', { governance: 'allowed' })
-  seedSource(raw, 's-blocked', 'https://feed.test/blocked', { governance: 'blocked' })
   raw.prepare(`INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, parent_logical_item_id, selected_delivery_id, selected_publisher_id, created_at) VALUES ('local-1', 'local', ?, 'none', NULL, NULL, NULL, ?)`).run(NOW, NOW)
   seedTombstone(raw, 'tomb-1', 'https://blocked.example/x')
@@ -136,12 +134,4 @@ test('POST hide/restore/purge/unblock: the full disposition map (404 neutral / d
   // restore on a visible (non-hidden) item → not applicable 409 (distinct from idempotency)
   expect(await j('/admin/items/li-1/restore', { commandId: 'na1', category: 'false_positive' })).toEqual([409, { model: 'logical-v2', error: 'not applicable' }])
-  // purge on an allowed (non-blocked) source → 409
-  expect(await j('/admin/sources/s-allowed/purge', { commandId: 'nb1', category: 'abuse' })).toEqual([409, { model: 'logical-v2', error: 'source not blocked' }])
-  // purge unknown source → neutral 404
-  expect(await j('/admin/sources/nope/purge', { commandId: 'pu1', category: 'abuse' })).toEqual([404, { model: 'logical-v2', error: 'item unavailable' }])
-  // purge blocked → 200 purged
-  const [ps, pb] = await j('/admin/sources/s-blocked/purge', { commandId: 'pg1', category: 'abuse' })
-  expect(ps).toBe(200)
-  expect(pb).toMatchObject({ model: 'logical-v2', kind: 'purged' })
   // unblock → 200
   const [us, ub] = await j('/admin/tombstones/tomb-1/unblock', { commandId: 'ub1', category: 'remediated' })
@@ -415,5 +405,5 @@ test('every V3 review route answers [401,403,403,200] for [none,anon,registered,
     hide: (h) => app.request('/admin/items/hide-item/hide', post(h, { commandId: `hide-${key(h)}`, category: 'spam' })),
     restore: (h) => app.request('/admin/items/restore-item/restore', post(h, { commandId: `restore-${key(h)}`, category: 'false_positive' })),
-    purge: (h) => app.request('/admin/sources/s-blocked/purge', post(h, { commandId: `purge-${key(h)}`, category: 'abuse' })),
+    delete: (h) => app.request('/admin/sources/s-blocked/delete', post(h, { commandId: `delete-${key(h)}`, block: false })),
     unblock: (h) => app.request('/admin/tombstones/tomb-authz/unblock', post(h, { commandId: `unblock-${key(h)}`, category: 'remediated' })),
     detail: (h) => app.request('/admin/items/hide-item', { headers: h }),
diff --git a/core/test/logical-v3-vertical.test.ts b/core/test/logical-v3-vertical.test.ts
index 5010d9a..b7d89f9 100644
--- a/core/test/logical-v3-vertical.test.ts
+++ b/core/test/logical-v3-vertical.test.ts
@@ -2,4 +2,5 @@ import { test, expect, vi } from 'vitest'
 import { randomUUID, createHash } from 'node:crypto'
 import Database from 'better-sqlite3'
+import { purge } from './purge-helper.ts'
 import { createSqliteRepository } from '../src/storage/sqlite.ts'
 import { createDatabaseContext } from '../src/logical/database.ts'
@@ -80,6 +81,4 @@ const hide = (store: Store, id: string, commandId: string, category: AuditCatego
 const restore = (store: Store, id: string, commandId: string) =>
   store.restoreItem({ command: env(commandId, fp(['restore', id, ADMIN, 'false_positive'])), logicalItemId: id, category: 'false_positive', note: null, now: NOW })
-const purge = (store: Store, sourceId: string, commandId: string, category: AuditCategory = 'abuse') =>
-  store.purgeSource({ command: env(commandId, fp(['purge', sourceId, ADMIN, category])), sourceId, category, note: null, now: NOW })
 
 // --- seeds -------------------------------------------------------------------
@@ -488,7 +487,5 @@ test('purge: a blocked source sharing items with another source and a local item
   const resetsBefore = count(raw, 'logical_journal_v2', "WHERE kind = 'reset'")
 
-  const res = purge(store, 's_bad', 'p1')
-  expect(res.kind).toBe('purged')
-  const tombstoneId = (res as { tombstoneId: string }).tombstoneId
+  const tombstoneId = purge(raw, 's_bad')
 
   // survivors: the local origin, and the shared item via s_ok's still-eligible delivery
@@ -534,5 +531,5 @@ test('purge: the tombstone URL and its aliases block direct subscription AND eve
   raw.prepare(`INSERT INTO source_aliases_v2 (url, source_id, created_at) VALUES (?, 's_bad', ?)`).run(ALIAS, NOW)
   raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 's_bad'`).run()
-  expect(purge(store, 's_bad', 'p1').kind).toBe('purged')
+  purge(raw, 's_bad')
 
   // direct subscription: byte-identical to the ordinary unavailable result, for
diff --git a/core/test/migration-cutover.test.ts b/core/test/migration-cutover.test.ts
index 1a385a6..1cd3a1c 100644
--- a/core/test/migration-cutover.test.ts
+++ b/core/test/migration-cutover.test.ts
@@ -1,2 +1,3 @@
+import { purge } from './purge-helper.ts'
 import { test, expect } from 'vitest'
 import { createHmac } from 'node:crypto'
@@ -502,11 +503,5 @@ test('a purged aggregate source leaves no reservation to outlive it — the hand
   expect(count(raw, 'handle_reservations_v2')).toBe(0)
 
-  // block, then purge through the ordinary V3 command (block is a prerequisite).
-  raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 'u1'`).run()
-  const result = store.purgeSource({
-    command: { actorScope: 'administrator', actorId: 'admin1', commandId: 'c-purge', requestFingerprint: 'fp-purge' },
-    sourceId: 'u1', category: 'operator_policy', note: null, now: NOW,
-  })
-  expect(result.kind).toBe('purged')
+  purge(raw, 'u1', { now: NOW })
   expect(count(raw, 'remote_publishers_v2', `WHERE id = '${publisherId}'`)).toBe(0) // fully unreferenced → deleted
 
diff --git a/core/test/purge-helper.ts b/core/test/purge-helper.ts
new file mode 100644
index 0000000..26157a5
--- /dev/null
+++ b/core/test/purge-helper.ts
@@ -0,0 +1,17 @@
+import type Database from 'better-sqlite3'
+import type { AuditCategory } from '../src/domain/types.ts'
+import { appendJournal } from '../src/logical/journal.ts'
+import { removeSourceEvidence, writePurgeTombstone } from '../src/logical/tombstones.ts'
+
+// Remove one source for good, with its block record: the storage half of
+// "Delete, and also block" without the admin command around it.
+export function purge(raw: InstanceType<typeof Database>, sourceId: string, opts: { category?: AuditCategory; now?: string } = {}): string {
+  const now = opts.now ?? '2026-07-24T00:00:00.000Z'
+  return raw.transaction(() => {
+    const canonicalUrl = raw.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string
+    const tombstoneId = writePurgeTombstone(raw, { sourceId, canonicalUrl, category: opts.category ?? 'abuse', note: null, actorId: 'admin-1', now })
+    removeSourceEvidence(raw, { sourceId, now })
+    appendJournal(raw, { kind: 'reset', changeMask: 'barrier' }, now)
+    return tombstoneId
+  })()
+}
diff --git a/core/test/source-cleanup.test.ts b/core/test/source-cleanup.test.ts
index 6e106bf..f6a59a3 100644
--- a/core/test/source-cleanup.test.ts
+++ b/core/test/source-cleanup.test.ts
@@ -51,7 +51,4 @@ function insertAudit(raw: Raw, sourceId: string): void {
 // fingerprintRequest(['reap', id])) so a reused commandId against a
 // different sourceId conflicts here exactly as it would over HTTP.
-function reapCmd(commandId: string, sourceId: string): CommandEnvelope {
-  return { actorScope: 'administrator', actorId: 'admin-1', commandId, requestFingerprint: fingerprintRequest(['reap', sourceId]) }
-}
 
 // --- Step 2: cleanup matrix — last-subscriber deletion, retention, ledger ---
@@ -280,159 +277,12 @@ test('unsubscribing from a source never subscribed to returns unknown, ledgered
 })
 
-// --- Task 2 (admin-governance-visibility): operator reap (POST /admin/sources/:id/reap) ---
-
-test('operator reap refuses a non-allowed-governance source', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const quarantined = insertSourceRow(raw, { canonicalUrl: 'https://reap-q.test/feed', governance: 'quarantined' })
-
-  const result = await repo.sources.reapSource({ command: reapCmd('r1', quarantined), sourceId: quarantined, force: true, now: NOW })
-  expect(result).toEqual({ kind: 'refused', reason: 'not_allowed' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-
-  repo.close()
-})
-
-test('operator reap refuses a source with any subscription, even force', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const owner = await repo.createLocalUser({ handle: 'reap-owner-1', displayName: 'ReapOwner1' })
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-sub.test/feed' })
-  insertSubscription(raw, owner.id, src, 'pending')
-
-  const result = await repo.sources.reapSource({ command: reapCmd('r2', src), sourceId: src, force: true, now: NOW })
-  expect(result).toEqual({ kind: 'refused', reason: 'has_subscribers' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-
-  repo.close()
-})
-
-test('operator reap refuses a federated source, even force', async () => {
+test('the automatic cleanup keeps an admin-retained source and one with moderation history', async () => {
   const repo = await createSqliteRepository(':memory:')
   const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-fed.test/feed' })
-  insertFederationRow(raw, src)
-
-  const result = await repo.sources.reapSource({ command: reapCmd('r3', src), sourceId: src, force: true, now: NOW })
-  expect(result).toEqual({ kind: 'refused', reason: 'federated' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-
-  repo.close()
-})
-
-test('operator reap refuses verified-origin evidence without force, but force removes source AND evidence', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-verified.test/feed' })
-  seedEvidence(raw, src, { verified: true })
-
-  const refused = await repo.sources.reapSource({ command: reapCmd('r4a', src), sourceId: src, force: false, now: NOW })
-  expect(refused).toEqual({ kind: 'refused', reason: 'verified_origin_evidence' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-  expect(countRows(raw, 'publisher_claims_v2')).toBe(1)
-
-  const forced = await repo.sources.reapSource({ command: reapCmd('r4b', src), sourceId: src, force: true, now: NOW })
-  expect(forced).toEqual({ kind: 'reaped' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(0)
-  expect(countRows(raw, 'publisher_claims_v2')).toBe(0) // the evidence was actually removed, not just the source row
-
-  repo.close()
-})
-
-// Highest-risk regression check for this task: admin_retained and
-// source_audit_v2 are gated INSIDE the shared reapSource on `!opts.force` —
-// they are NOT unconditionally bypassed by the operator route. force: false
-// (or omitted) refuses on either signal, exactly like auto-reap; force: true
-// lifts both.
-test('operator reap refuses an admin_retained source without force, force lifts it', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-retained.test/feed', adminRetained: true })
-
-  const keptByAutoReap = raw.transaction(() => reapSourceIfOrphaned(raw, src, NOW))()
-  expect(keptByAutoReap).toBe(false)
-
-  const refused = await repo.sources.reapSource({ command: reapCmd('r5a', src), sourceId: src, force: false, now: NOW })
-  expect(refused).toEqual({ kind: 'refused', reason: 'admin_retained' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-
-  const forced = await repo.sources.reapSource({ command: reapCmd('r5b', src), sourceId: src, force: true, now: NOW })
-  expect(forced).toEqual({ kind: 'reaped' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(0)
-
-  repo.close()
-})
-
-test('operator reap refuses a source with audit history without force, force lifts it', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-audited.test/feed' })
-  insertAudit(raw, src)
-
-  const keptByAutoReap = raw.transaction(() => reapSourceIfOrphaned(raw, src, NOW))()
-  expect(keptByAutoReap).toBe(false)
-
-  const refused = await repo.sources.reapSource({ command: reapCmd('r5c', src), sourceId: src, force: false, now: NOW })
-  expect(refused).toEqual({ kind: 'refused', reason: 'audit_history' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(1)
-  expect(countRows(raw, 'source_audit_v2')).toBe(1)
-
-  const forced = await repo.sources.reapSource({ command: reapCmd('r5d', src), sourceId: src, force: true, now: NOW })
-  expect(forced).toEqual({ kind: 'reaped' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(0)
-  expect(countRows(raw, 'source_audit_v2')).toBe(0) // cascade-deleted with the source row
-
-  repo.close()
-})
-
-test('operator reap is ledgered and idempotent on replay, no second effect', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-replay.test/feed' })
-
-  const cmd = reapCmd('r6', src)
-  const first = await repo.sources.reapSource({ command: cmd, sourceId: src, force: false, now: NOW })
-  expect(first).toEqual({ kind: 'reaped' })
-  expect(countRows(raw, 'command_ledger_v2')).toBe(1)
-
-  const replay = await repo.sources.reapSource({ command: cmd, sourceId: src, force: false, now: NOW })
-  expect(replay).toEqual(first)
-  expect(countRows(raw, 'command_ledger_v2')).toBe(1) // no second ledger row
-
-  repo.close()
-})
-
-test('a refused reap is never ledgered, so the same commandId re-judges against live state and can succeed', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-  const src = insertSourceRow(raw, { canonicalUrl: 'https://reap-retry.test/feed' })
-  seedEvidence(raw, src, { verified: true })
-
-  const refused = await repo.sources.reapSource({ command: reapCmd('r7a', src), sourceId: src, force: false, now: NOW })
-  expect(refused).toEqual({ kind: 'refused', reason: 'verified_origin_evidence' })
-  expect(countRows(raw, 'command_ledger_v2')).toBe(0) // refusals are never ledgered, unlike 'reaped'
-
-  // Same commandId, now with force:true -> refusal was never stored, so this
-  // re-evaluates against live state (not a replay) and succeeds.
-  const sameIdRetry = await repo.sources.reapSource({ command: reapCmd('r7a', src), sourceId: src, force: true, now: NOW })
-  expect(sameIdRetry).toEqual({ kind: 'reaped' })
-  expect(countRows(raw, 'remote_sources_v2')).toBe(0)
-  expect(countRows(raw, 'command_ledger_v2')).toBe(1) // the successful reap IS ledgered
-
-  repo.close()
-})
-
-test('operator reap on an unknown source returns unknown, ledgered idempotently', async () => {
-  const repo = await createSqliteRepository(':memory:')
-  const raw = repo.raw
-
-  const result = await repo.sources.reapSource({ command: reapCmd('r8', 'missing-source'), sourceId: 'missing-source', force: true, now: NOW })
-  expect(result).toEqual({ kind: 'unknown' })
-  expect(countRows(raw, 'command_ledger_v2')).toBe(1)
-
-  const replay = await repo.sources.reapSource({ command: reapCmd('r8', 'missing-source'), sourceId: 'missing-source', force: true, now: NOW })
-  expect(replay).toEqual({ kind: 'unknown' })
-  expect(countRows(raw, 'command_ledger_v2')).toBe(1)
-
+  const retained = insertSourceRow(raw, { canonicalUrl: 'https://retained.test/feed', adminRetained: true })
+  const audited = insertSourceRow(raw, { canonicalUrl: 'https://audited.test/feed' })
+  insertAudit(raw, audited)
+  for (const id of [retained, audited]) expect(raw.transaction(() => reapSourceIfOrphaned(raw, id, NOW))()).toBe(false)
+  expect(countRows(raw, 'remote_sources_v2')).toBe(2)
   repo.close()
 })
diff --git a/docs/superpowers/documentation/API.md b/docs/superpowers/documentation/API.md
index 399c78a..409c914 100644
--- a/docs/superpowers/documentation/API.md
+++ b/docs/superpowers/documentation/API.md
@@ -308,4 +308,8 @@ This is a subset of what the cookie-authed admin UI can do — `approve`,
 cookie-authed only, not reachable via API key.
 
+`unblock` makes a source active again in one step (until 2026-12-28 it went to
+quarantine first). On an instance it also restores its author feeds, except the
+ones an admin had judged individually: those return to quarantine.
+
 ### Reading
 
diff --git a/docs/superpowers/documentation/RUNNING.md b/docs/superpowers/documentation/RUNNING.md
index 45aa18d..87bcf4e 100644
--- a/docs/superpowers/documentation/RUNNING.md
+++ b/docs/superpowers/documentation/RUNNING.md
@@ -601,5 +601,5 @@ automatic conversion surfaces a problem. An aborted conversion (preflight
 failure, crash before commit) leaves the old schema and data intact by
 construction and simply retries on the next boot; a completed conversion is
-final, and moderation tools (re-review, hide, purge) are how post-conversion
+final, and moderation tools (re-review, hide, delete) are how post-conversion
 problems get fixed forward from there.
 
````

---

### Task 4: Real data, then review

- [ ] **Step 1: Ask rmdes before copying a live database.** Then, on the copy only: start core and web locally with polling and mail off, delete the largest feed and the largest instance, and note the times. Over 2 seconds: stop and revise the spec.
- [ ] **Step 2: On the same copy,** check that every source is on exactly one page, and that the sources left blocked on 2026-12-28 can be deleted.
- [ ] **Step 3: Whole-branch review** (`superpowers:requesting-code-review`) and `/ponytail-review`. Fix what they find.
- [ ] **Step 4: Push the branch and ask rmdes** before merging or deploying.
