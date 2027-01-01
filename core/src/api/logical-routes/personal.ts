import type { Hono, Context } from 'hono'
import { MAX_NAME } from '../../domain/profile.ts'
import { jsonWrite, isBadSourceUrl, checkedAnswer, IDEMPOTENCY_CONFLICT, NEUTRAL_UNAVAILABLE, NOT_YET } from '../app.ts'
import { HandleTakenError } from '../../domain/types.ts'
import type { LogicalReader } from '../../logical/store.ts'
import type { ProjectionViewer, PublicLocalAccount } from '../../logical/types.ts'
import type { Auth } from '../../auth.ts'
import type { UserDirectory } from '../auth.ts'
import { apiKeyAuth } from '../auth.ts'
import type { Service } from '../../domain/service.ts'
import type { WriteLimits } from '../post-limit.ts'
import type { SourceService } from '../../domain/source-service.ts'
import { idList, isString, readJsonBody, clampLimit, decodeBeforeCursor, MAX_API_KEYS_PER_USER } from './shared.ts'
import type { ApiKeyCreation } from './shared.ts'

// =============================================================================
// Authed personal API (2026-08-01 design, phase 2) — GET /me/timeline, GET /me/posts
// =============================================================================
// Key-authed equivalents of the browser's own Personal tab / own-posts view.
// Unlike GET /timeline (session-optional, handle-driven, never mints a
// guest — see mountLogicalReadRoutes' viewerAccount comment), these always
// require a key and resolve the account from its owner via ensureCoreUser —
// a different trust class from that function's stated invariant, which is
// why this is a SEPARATE mount function rather than two more app.get() calls
// folded into mountLogicalReadRoutes (rev 2 — ponytail-review traced the
// invariant collision this would cause).

export interface PersonalApiDeps {
  store: LogicalReader
  auth: Auth
  users: UserDirectory
  service: Service
  sourceService: SourceService
  limits: WriteLimits // app.ts's own instances: cookie and key writes share one budget
  onRename?: (userId: string) => void // app.ts: checks the links again for the new handle
}

// Whitelisted to exactly what apiKeyAuth actually gates somewhere in this
// file (Global Constraints) — a raw request can't mint a key scoped to a
// permission no route checks yet. Phase 2 added timeline:read/posts:read;
// phase 3 adds posts:write, follows:write, profile:write (Tasks 1-3's
// routes). admin.* (phase 4) stays deliberately absent.
const ALLOWED_KEY_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  timeline: ['read'],
  posts: ['read', 'write'],
  follows: ['write'],
  profile: ['write']
}
function isValidKeyPermissions(v: unknown): v is Record<string, string[]> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const entries = Object.entries(v as Record<string, unknown>)
  if (entries.length === 0) return false
  return entries.every(([resource, actions]) => {
    // Object.hasOwn, not bare indexing: a crafted resource key like
    // "toString" or "__proto__" would otherwise resolve to an inherited
    // Object.prototype member instead of undefined, and the subsequent
    // `allowed.includes` throws a TypeError that surfaces as a raw 500.
    if (!Object.hasOwn(ALLOWED_KEY_PERMISSIONS, resource)) return false
    const allowed = ALLOWED_KEY_PERMISSIONS[resource]
    return Array.isArray(actions) && actions.length > 0 && actions.every((a) => typeof a === 'string' && allowed.includes(a))
  })
}

// One handler per action, for a session (app.ts) and for a key (below). Who may call it, the
// rate limits and the size of the body are the business of the path it is mounted on.

export const deleteOwnPost = (service: Service) => async (c: Context) => {
  const me = c.get('coreUser')
  const post = await service.getPost(c.req.param('id') ?? '')
  if (!post) return c.json({ error: 'unknown post' }, 404)
  if (post.source !== 'local' || post.authorId !== me.id) return c.json({ error: 'not deletable' }, 403)
  const result = await service.deletePost(post.id, { kind: 'author' })
  if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown post' : 'not a local post' }, result.error === 'unknown' ? 404 : 409)
  return c.json({ ok: true }, 200)
}

export const unfollow = (service: Service) => async (c: Context) => {
  const target = await service.getUserByHandle((c.req.param('target') ?? '').toLowerCase())
  if (!target) return c.json({ error: 'unknown user' }, 404)
  await service.removeFollow(c.get('coreUser').id, target)
  return c.json({ ok: true }, 200)
}

// place: into the channels the member chose, for what they did not follow before.
export const subscribe = (sources: SourceService, place?: (me: string, kind: 'feed' | 'person', ref: string, channels: string[]) => void) => async (c: Context) => {
  const body = await readJsonBody(c)
  if (!body) return c.json({ error: 'body invalid' }, 400)
  const { url, commandId } = body
  if (!isString(url, 1, 2048)) return c.json({ error: 'url invalid' }, 400)
  if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
  if (body.check !== undefined && typeof body.check !== 'boolean') return c.json({ error: 'check invalid' }, 400)
  const channels = body.channels === undefined ? null : idList(body.channels)
  if (body.channels !== undefined && !channels) return c.json({ error: 'channels invalid' }, 400)
  let result
  try {
    result = await sources.subscribeByUrl(c.get('coreUser'), url, commandId, { check: body.check !== false })
  } catch (err) {
    if (isBadSourceUrl(err)) return c.json({ error: 'url invalid' }, 400)
    throw err
  }
  switch (result.kind) {
    case 'source': {
      const subscription = result.subscription
      if (channels && result.created) place?.(c.get('coreUser').id, 'feed', subscription.sourceId, channels)
      // Pending answers the neutral payload ONLY — never the owner
      // projection, which would leak that the source is under review.
      if (subscription.subscriptionState !== 'active') {
        return c.json({ subscription: 'pending', message: 'This source is awaiting review.' }, result.created ? 202 : 200)
      }
      return c.json({ subscription }, result.created ? 201 : 200)
    }
    case 'local':
      if (channels && result.created) place?.(c.get('coreUser').id, 'person', result.follow.id, channels)
      return c.json({ follow: result.follow }, result.created ? 201 : 200)
    case 'cap':
      return c.json({ error: 'subscription limit reached' }, 429)
    case 'conflict':
      return c.json(IDEMPOTENCY_CONFLICT, 409)
    case 'waiting':
      return c.json(NOT_YET, 403)
    case 'checked':
    case 'limited':
      return checkedAnswer(c, result)
    default:
      return c.json(NEUTRAL_UNAVAILABLE, 409)
  }
}

export const unsubscribe = (sources: SourceService) => async (c: Context) => {
  const body = await readJsonBody(c)
  if (!body || !isString(body.commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
  const result = await sources.unsubscribe(c.get('coreUser').id, c.req.param('sourceId') ?? '', body.commandId)
  if (result.kind === 'unknown') return c.json({ error: 'unknown subscription' }, 404)
  if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
  // sourceRemoved is deliberately NOT surfaced: whether the source row
  // survived is a function of governance/federation/retention, which an
  // ordinary DTO never reveals.
  return c.json({ ok: true }, 200)
}

export const rename = (service: Service, onRename?: (userId: string) => void) => async (c: Context) => {
  const body = await readJsonBody(c)
  if (!body) return c.json({ error: 'body invalid' }, 400)
  const { handle, displayName } = body
  if (handle !== undefined && !isString(handle, 1, 64)) return c.json({ error: 'handle invalid' }, 400)
  if (displayName !== undefined && !isString(displayName, 1, MAX_NAME)) return c.json({ error: 'displayName invalid' }, 400)
  if (handle === undefined && displayName === undefined) return c.json({ error: 'nothing to update' }, 400)
  try {
    const user = await service.updateUserProfile(c.get('coreUser').id, {
      ...(handle !== undefined ? { handle: handle.toLowerCase() } : {}),
      ...(displayName !== undefined ? { displayName } : {}),
    }, { isAdmin: c.get('isAdmin') }) // only a session sets it: a key never takes a reserved name
    if (user.handle !== c.get('coreUser').handle) onRename?.(user.id)
    return c.json({ user })
  } catch (err) {
    if (err instanceof HandleTakenError) return c.json({ error: 'handle already taken' }, 409)
    throw err
  }
}

export function mountPersonalApiRoutes(app: Hono, deps: PersonalApiDeps): void {
  const { store, auth, users, service, sourceService, limits, onRename } = deps
  const apiKeyCreateApi = auth.api as unknown as ApiKeyCreation

  function accountOf(c: Context): PublicLocalAccount {
    const u = c.get('coreUser')
    return { id: u.id, handle: u.handle, displayName: u.displayName }
  }

  app.get('/me/timeline', apiKeyAuth(auth, users, { timeline: ['read'] }), (c) => {
    const before = decodeBeforeCursor(c)
    if (before === 'invalid') return c.json({ error: 'invalid cursor' }, 400)
    const limit = clampLimit(c.req.query('limit'))
    const account = accountOf(c)
    const viewer: ProjectionViewer = { localAccountId: account.id }
    const result = store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'personal', account }, before, limit, viewer }))
    return c.json(result)
  })

  app.get('/me/posts', apiKeyAuth(auth, users, { posts: ['read'] }), (c) => {
    const before = decodeBeforeCursor(c)
    if (before === 'invalid') return c.json({ error: 'invalid cursor' }, 400)
    const limit = clampLimit(c.req.query('limit'))
    const account = accountOf(c)
    const viewer: ProjectionViewer = { localAccountId: account.id }
    const result = store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'local_author', account }, before, limit, viewer }))
    return c.json(result)
  })

  // --- key-authed post create/edit/delete (posts:write, phase 3) ---------
  // POST and PATCH are not shared with app.ts's `/posts`: a session can also attach pictures,
  // reply to a web page and answer a webmention.
  app.post('/me/posts', apiKeyAuth(auth, users, { posts: ['write'] }), limits.posts, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { content, inReplyTo } = body
    if (!isString(content, 1, 100000)) return c.json({ error: 'content invalid' }, 400)
    if (inReplyTo !== undefined && !isString(inReplyTo, 1, 64)) return c.json({ error: 'inReplyTo invalid' }, 400)
    let post
    if (typeof inReplyTo === 'string') {
      post = await service.resolveReplyTarget(inReplyTo)
      if (!post) return c.json({ error: 'unknown post' }, 404)
    }
    const me = c.get('coreUser')
    const result = await service.submitPost(me, { content, ...(post && { inReplyTo: { post } }) })
    if (result.kind === 'held') return c.json({ held: true }, 202)
    if (result.kind === 'full') return c.json({ error: 'You already have 10 posts waiting for review.' }, 409)
    if (result.kind === 'too_long') return c.json({ error: 'Until your account is approved, a post can have at most 10,000 characters.' }, 400)
    if (result.kind !== 'published') return c.json({ error: 'unknown post' }, 404) // only an act ends otherwise
    return c.json({ post: result.post }, 201)
  })

  app.patch('/me/posts/:id', apiKeyAuth(auth, users, { posts: ['write'] }), limits.posts, jsonWrite, async (c) => {
    const me = c.get('coreUser')
    const post = await service.getPost(c.req.param('id'))
    if (!post) return c.json({ error: 'unknown post' }, 404)
    if (post.source !== 'local' || post.authorId !== me.id) return c.json({ error: 'not editable' }, 403)
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { content } = body
    if (!isString(content, 1, 100000)) return c.json({ error: 'content invalid' }, 400)
    const entry = await service.editLocalPost(post, content, me)
    // A post deleted under this edit refuses it — same status
    // as the ownership check above, since both are "you may not edit this".
    if ('error' in entry) return c.json({ error: 'not editable' }, 403)
    return c.json({ post: entry }, 200)
  })

  app.delete('/me/posts/:id', apiKeyAuth(auth, users, { posts: ['write'] }), limits.takingBack, jsonWrite, deleteOwnPost(service))

  // --- key-authed follow/unfollow (follows:write, phase 3 task 2a) --------
  // The `api-` in these paths: Hono matches method and path, and app.ts has the bare ones for a
  // session. Following is not shared: a session also finds its own account while it waits.
  app.post('/me/api-follows', apiKeyAuth(auth, users, { follows: ['write'] }), limits.follows, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body || !isString(body.handle, 1, 64)) return c.json({ error: 'handle invalid' }, 400)
    const target = await service.getPublicUser(body.handle.toLowerCase())
    if (!target) return c.json({ error: 'unknown user' }, 404)
    await service.addFollow(c.get('coreUser'), target)
    return c.json({ ok: true }, 200)
  })

  app.delete('/me/api-follows/:target', apiKeyAuth(auth, users, { follows: ['write'] }), unfollow(service))

  // No registeredOnly(), as the session's route has: only registered people can have a key, and
  // after apiKeyAuth it would refuse every request (auth.ts).
  app.post('/me/api-subscriptions', apiKeyAuth(auth, users, { follows: ['write'] }), limits.follows, jsonWrite, subscribe(sourceService))
  app.delete('/me/api-subscriptions/:sourceId', apiKeyAuth(auth, users, { follows: ['write'] }), jsonWrite, unsubscribe(sourceService))

  app.patch('/me/api-profile', apiKeyAuth(auth, users, { profile: ['write'] }), limits.renames, jsonWrite, rename(service, onRename))

  // Cookie-authed (a user manages their OWN keys from the browser, before
  // any key exists to authenticate WITH) — not apiKeyAuth. See ApiKeyCreation
  // above for why this can't just be a web-side fetch to better-auth's own
  // /api-key/create REST endpoint.
  //
  // Breadcrumb for whoever builds phase 4: this route's own in-process call
  // to apiKeyCreateApi.createApiKey below carries neither `ctx.request` nor
  // `ctx.headers`, so it is invisible to a session-keyed better-auth
  // `hooks.before` (auth.ts's own anonymous-session guard on the REST
  // /api-key/create endpoint is exactly such a hook, and does not fire for
  // this call — confirmed: that's why SERVER_ONLY_PROPERTY doesn't fire for
  // this route's own `permissions` field either). This route is safe today
  // only because it enforces its own registered-only check explicitly, right
  // above. Any FUTURE in-process issuance path (a phase-4 admin equivalent of
  // this route, say) must do the same — it cannot rely on a hook that only
  // sees real HTTP requests.
  app.post('/me/api-keys', jsonWrite, async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'authentication required' }, 401)
    // Same cast + field sessionAuth uses for the same purpose (api/auth.ts).
    // Self-serve keys are scoped to registered users (spec) — an anonymous
    // guest's session cookie passes hasSession on the web side, so this is
    // the real boundary.
    if ((session.user as { isAnonymous?: boolean | null }).isAnonymous === true) return c.json({ error: 'registration required' }, 403)
    if (users.people.isWaitingAuthUser(session.user.id)) return c.json(NOT_YET, 403)
    const body = await readJsonBody(c)
    // 32, not an arbitrary round number: the apiKey plugin's real
    // maximumNameLength default (confirmed in the installed source,
    // @better-auth/api-key/dist/index.mjs — core/src/auth.ts's apiKey()
    // config never overrides it). A longer name used to reach the plugin's
    // own check and throw past this route as a raw 500.
    if (!body || !isString(body.name, 1, 32)) return c.json({ error: 'name invalid' }, 400)
    if (!isValidKeyPermissions(body.permissions)) return c.json({ error: 'permissions invalid' }, 400)
    // Security audit M4: without this, a scripted caller could mint keys
    // without bound to cycle past the plugin's per-KEY 300/hr rate limit.
    if ((await users.countApiKeys(session.user.id, 'user')) >= MAX_API_KEYS_PER_USER) {
      return c.json({ error: 'api key limit reached' }, 429)
    }
    try {
      const created = await apiKeyCreateApi.createApiKey({
        body: { configId: 'user', userId: session.user.id, name: body.name, permissions: body.permissions }
      })
      return c.json({ id: created.id, key: created.key, name: created.name, prefix: created.prefix }, 201)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'could not create key' }, 400)
    }
  })
}
