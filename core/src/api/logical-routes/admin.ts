import { fetchHistoryDays } from '../../logical/fetch-history.ts'
import { readPictureLimits } from '../../storage/pictures-sqlite.ts'
import type { Context, Hono } from 'hono'
import { jsonWrite, pageArgs, readTabOverrides, readSwitches, readSite, establishFederation, isAttributionMode, isAuditCategory, IDEMPOTENCY_CONFLICT } from '../app.ts'
import { SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../../domain/source-repository.ts'
import type { SourceRepository, SourceTransitionAction } from '../../domain/source-repository.ts'
import type { Auth } from '../../auth.ts'
import type { UserDirectory } from '../auth.ts'
import { apiKeyAuthAdmin } from '../auth.ts'
import type { Service } from '../../domain/service.ts'
import type { SourceService } from '../../domain/source-service.ts'
import type { FeedContext } from '../../domain/feed.ts'
import { isString, readJsonBody, MAX_API_KEYS_PER_USER, readRemovalBody } from './shared.ts'
import type { ApiKeyCreation } from './shared.ts'

// =============================================================================
// admin-tier API key issuance (phase 4 Task 2)
// =============================================================================

export interface AdminApiDeps {
  auth: Auth
  users: UserDirectory
  adminEmails: ReadonlySet<string>
  service: Service
  sourceRepo: SourceRepository
  sourceService: SourceService
  logicalStore: { schedulerStats(input: { now: string; pollSeconds: number }): unknown }
  feeds: FeedContext
  websubMode: string
  pushInEnabled: boolean
  mailEnabled: boolean
  pollSeconds: number
}

// The spec's six named governance verbs (Global Constraints) — a RESTRICTED
// subset of SOURCE_TRANSITIONS' full ten-action matrix (pause, resume,
// quarantine, allow, approve, reject, revoke, block, unblock,
// set_attribution_mode). approve/reject/revoke/set_attribution_mode stay
// cookie-authed-only.
const ADMIN_API_ALLOWED_ACTIONS: ReadonlySet<string> = new Set(['pause', 'resume', 'quarantine', 'allow', 'block', 'unblock'])

// Mirrors ALLOWED_KEY_PERMISSIONS's shape and purpose exactly, scoped to the
// admin.* vocabulary — a raw request can't mint an admin key for a
// permission no admin-tier route checks yet (Tasks 3-5 add the routes this
// whitelist names; it is deliberately written to their FINAL shape now so
// this task doesn't need revisiting per later task).
const ALLOWED_ADMIN_KEY_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  'admin.read': ['read'],
  'admin.sources': ['write'],
  'admin.moderation': ['write'],
}
function isValidAdminKeyPermissions(v: unknown): v is Record<string, string[]> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const entries = Object.entries(v as Record<string, unknown>)
  if (entries.length === 0) return false
  return entries.every(([resource, actions]) => {
    if (!Object.hasOwn(ALLOWED_ADMIN_KEY_PERMISSIONS, resource)) return false
    const allowed = ALLOWED_ADMIN_KEY_PERMISSIONS[resource]
    return Array.isArray(actions) && actions.length > 0 && actions.every((a) => typeof a === 'string' && allowed.includes(a))
  })
}

// One handler per action, for a session (app.ts) and for a key (below). Who may call it, the
// rate limits and the size of the body are the business of the path it is mounted on.

export const listSources = (repo: SourceRepository) => async (c: Context) => {
  const args = pageArgs(c)
  if (args instanceof Response) return args
  const filter = c.req.query('filter')
  if (filter !== undefined && filter !== 'instance' && filter !== 'feed' && filter !== 'governance' && filter !== 'orphan') return c.json({ error: 'filter invalid' }, 400)
  const q = c.req.query('q')
  if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
  return c.json(await repo.listSourceSummaries(args.cursor, args.limit, filter, q))
}

export const transitionSource = (sources: SourceService, repo: SourceRepository) => async (c: Context) => {
  // Route segments are hyphenated; only this one differs from its domain
  // action, every other segment is its action verbatim.
  const segment = c.req.param('action') ?? ''
  const action = (segment === 'attribution-mode' ? 'set_attribution_mode' : segment) as SourceTransitionAction
  // hasOwn, not `in`: `constructor`/`__proto__` are inherited keys.
  if (!Object.hasOwn(SOURCE_TRANSITIONS, action)) return c.json({ error: 'action invalid' }, 400)
  const body = await readJsonBody(c)
  if (!body) return c.json({ error: 'body invalid' }, 400)
  const { category, note, commandId, attributionMode } = body
  if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
  if (category === undefined || category === null) {
    if (!CATEGORY_OPTIONAL_ACTIONS.has(action)) return c.json({ error: 'category invalid' }, 400)
  } else if (!isAuditCategory(category)) return c.json({ error: 'category invalid' }, 400)
  if (note !== undefined && note !== null && !isString(note, 0, 2000)) return c.json({ error: 'note invalid' }, 400)
  // Required for set_attribution_mode, optional-but-valid everywhere else.
  if ((attributionMode !== undefined || action === 'set_attribution_mode') && !isAttributionMode(attributionMode)) return c.json({ error: 'attributionMode invalid' }, 400)

  // The command runs FIRST, so the ledger answers before anything else: a
  // replayed command id returns its stored result (spec §11) instead of
  // being re-judged against state its own first run already changed.
  const id = c.req.param('id') ?? ''
  const result = await sources.transition({
    sourceId: id, action, category: isAuditCategory(category) ? category : null,
    note: typeof note === 'string' ? note : null,
    ...(isAttributionMode(attributionMode) ? { attributionMode } : {}),
    commandId, actorId: c.get('coreUser').id, actorKind: 'administrator',
  })
  if (result.kind === 'applied') return c.json({ source: result.source, audit: result.audit }, 200)
  // An unknown source is ledgered like any other outcome, so this 404 consumes
  // the commandId: reusing it against a VALID source then conflicts. The admin
  // UI pins one commandId per (source, action), so only direct API callers can
  // hit that; the alternative — pre-checking existence outside the command —
  // is what caused replays of a SUCCESSFUL transition to 409.
  if (result.kind === 'unknown') return c.json({ error: 'unknown source' }, 404)
  // The repository collapses an illegal transition and an idempotency
  // conflict into one {kind:'conflict'}; the exported matrix is what tells
  // them apart, so ask it here — only now that a replay is ruled out. A
  // concurrent transition between the command and this read still lands as
  // 'idempotency conflict' — a mislabel in a race, never a wrong write (the
  // conflict already wrote nothing).
  const detail = await repo.getSourceDetail(id)
  if (!detail) return c.json({ error: 'unknown source' }, 404)
  const axes = { operation: detail.source.operation, governance: detail.source.governance, federation: detail.federationStatus }
  if (SOURCE_TRANSITIONS[action](axes) === null) return c.json({ error: 'invalid transition' }, 409)
  return c.json(IDEMPOTENCY_CONFLICT, 409)
}

export const overview = ({ service, websubMode, feeds, pushInEnabled, mailEnabled, adminEmails, logicalStore, pollSeconds }: AdminApiDeps) => (c: Context) => c.json({
  counts: service.instanceStats(),
  federation: { websub: websubMode, rssCloud: feeds.rssCloud, pushIn: pushInEnabled, publicUrl: feeds.publicUrl },
  mailEnabled,
  adminEmails: [...adminEmails],
  scheduler: logicalStore.schedulerStats({ now: new Date().toISOString(), pollSeconds }),
})

export const settings = (service: Service) => async (c: Context) =>
  c.json({
    maxSubsPerUser: Number(await service.getSetting('max_subs_per_user') ?? '500'),
    // 0 here means "unlimited" -- a different meaning of 0 than maxSubsPerUser above (0 = disabled).
    maxRemoteItemsPerSource: Number(await service.getSetting('max_remote_items_per_source') ?? '0'),
    maxRemoteItemAgeDays: Number(await service.getSetting('max_remote_item_age_days') ?? '0'),
    feedItemLimit: Number(await service.getSetting('feed_item_limit') ?? '50'),
    fetchHistoryDays: fetchHistoryDays(await service.getSetting('fetch_history_days')),
    ...(await readPictureLimits((k) => service.getSetting(k)).then((l) => ({ picturesPerPost: l.perPost, pictureMaxMb: l.maxMb, pictureSpaceMb: l.spaceMb }))),
    ...(await readSwitches((k) => service.getSetting(k))),
    ...(await readTabOverrides((k) => service.getSetting(k))),
    ...(await readSite((k) => service.getSetting(k))),
  })

export const removePost = (service: Service) => async (c: Context) => {
  const b = await readRemovalBody(c)
  if (b instanceof Response) return b
  const result = await service.deletePost(c.req.param('id') ?? '', { kind: 'administrator', category: b.category, note: b.note })
  if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown post' : 'not a local post' }, result.error === 'unknown' ? 404 : 409)
  return c.json({ ok: true }, 200)
}

// Mounted from app.ts AFTER app.use('/admin/*', authed, requireAdmin()) —
// see this plan's Global Constraints (Hono middleware is registration-order
// dependent, verified live). Every route here already runs behind that
// gate; c.get('coreUser') is already set by `authed` by the time any
// handler below runs.
export function mountAdminApiRoutes(app: Hono, deps: AdminApiDeps): void {
  const { auth, users } = deps
  const apiKeyCreateApi = auth.api as unknown as ApiKeyCreation

  app.post('/admin/api-keys', jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body || !isString(body.name, 1, 32)) return c.json({ error: 'name invalid' }, 400)
    if (!isValidAdminKeyPermissions(body.permissions)) return c.json({ error: 'permissions invalid' }, 400)
    // userId MUST be the better-auth authUserId (session.user.id), NOT
    // c.get('coreUser').id (the RSC-domain `users` table's own separately
    // generated UUID — see storage/sqlite.ts insertUser, `id: randomUUID()`).
    // apiKeyAuthAdmin's verification (api/auth.ts) and better-auth's own
    // /api-key/list + /api-key/delete REST endpoints all key a verified/
    // looked-up key's `referenceId` against the authUserId, exactly like
    // /me/api-keys above does with `userId: session.user.id`. Using
    // coreUser.id here (an earlier version of this route did) mints a key
    // that can never authenticate against any admin-api route (apiKeyAuthAdmin
    // looks up `users.getAuthUserAdminFields(referenceId)`, which finds
    // nothing for a `users`-table id) and is invisible to its own owner's
    // session via the standard list/delete endpoints — found live via Task
    // 6's manual UI check, root-caused, and covered by a regression test
    // above ("a key minted through this route actually works").
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'authentication required' }, 401)
    // Security audit M4: same cap as /me/api-keys, counted separately per
    // configId — see MAX_API_KEYS_PER_USER above.
    if ((await users.countApiKeys(session.user.id, 'admin')) >= MAX_API_KEYS_PER_USER) {
      return c.json({ error: 'api key limit reached' }, 429)
    }
    try {
      const created = await apiKeyCreateApi.createApiKey({
        body: { configId: 'admin', userId: session.user.id, name: body.name, permissions: body.permissions },
      })
      return c.json({ id: created.id, key: created.key, name: created.name, prefix: created.prefix }, 201)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'could not create key' }, 400)
    }
  })

  const { adminEmails, service, sourceRepo, sourceService } = deps
  const readAdmin = apiKeyAuthAdmin(auth, users, adminEmails, { 'admin.read': ['read'] })

  app.get('/admin-api/sources', readAdmin, listSources(sourceRepo))

  app.get('/admin-api/users', readAdmin, (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json(service.listUsers(args.cursor, args.limit))
  })

  app.get('/admin-api/overview', readAdmin, overview(deps))
  app.get('/admin-api/settings', readAdmin, settings(service))

  const writeAdminSources = apiKeyAuthAdmin(auth, users, adminEmails, { 'admin.sources': ['write'] })

  app.post('/admin-api/sources/:id/:action', writeAdminSources, jsonWrite, async (c, next) => {
    if (!ADMIN_API_ALLOWED_ACTIONS.has(c.req.param('action'))) return c.json({ error: 'action invalid' }, 400)
    return next()
  }, transitionSource(sourceService, sourceRepo))

  app.post('/admin-api/sources', writeAdminSources, jsonWrite, (c) =>
    establishFederation(c, c.get('coreUser').id, 'administrator', sourceService))

  const writeAdminModeration = apiKeyAuthAdmin(auth, users, adminEmails, { 'admin.moderation': ['write'] })

  app.delete('/admin-api/users/:handle', writeAdminModeration, async (c) => {
    const result = await service.deleteLocalAccount(c.req.param('handle') ?? '')
    if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown user' : 'not a local account' }, result.error === 'unknown' ? 404 : 409)
    return c.json({ ok: true }, 200)
  })

  app.delete('/admin-api/posts/:id', writeAdminModeration, jsonWrite, removePost(service))
}
