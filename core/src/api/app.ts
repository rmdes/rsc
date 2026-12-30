import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { sessionAuth, registeredOnly, requireAdmin, bearerAuth } from './auth.ts'
import type { UserDirectory } from './auth.ts'
import { createWriteLimits } from './post-limit.ts'
import { mountLogicalRoutes, mountLogicalReadRoutes, mountPersonalApiRoutes, mountAdminApiRoutes, readRemovalBody } from './logical-routes.ts'
import type { LogicalRouteDeps } from './logical-routes.ts'
import { mountReviewRoutes } from './review-routes.ts'
import { mountCardRoutes } from './card-routes.ts'
import { mountLinkCardRoutes } from '../link-cards/routes.ts'
import { mountModerationRoutes, mountWebmentionRoutes, type WebmentionRouteDeps } from '../webmentions/routes.ts'
import { mountPeopleRoutes } from './people-routes.ts'
import { forYouNew, mountForYouRoutes } from './for-you-routes.ts'
import { createProfileTools, mountProfileRoutes, publicProfile, type ProfileTools } from './profile-routes.ts'
import { mountPageCardRoutes } from './page-card-routes.ts'
import { createPageLookup, pageAddress } from '../domain/page-lookup.ts'
import { readPageCard } from '../domain/read-page.ts'
import type { ReplyPage } from '../storage/page-cards-sqlite.ts'
import { siteOf } from '../webmentions/rules.ts'
import { createCards, type Cards } from '../cards/cards.ts'
import { createPhotoLoader } from '../cards/photo.ts'
import { inRange, PICTURE_LIMITS, pictureRefs, readPictureLimits, type PictureRef } from '../storage/pictures-sqlite.ts'
import { mountPictureRoutes, ownPictures } from './picture-routes.ts'
import { FETCH_HISTORY_DAYS, fetchHistoryDays } from '../logical/fetch-history.ts'
import { DomainError, HandleTakenError } from '../domain/types.ts'
import { MAX_NAME, UNSEEN } from '../domain/profile.ts'
import { buildFollowingOpml } from '../domain/opml.ts'
import { decodeCursor, fingerprintRequest, SOURCE_TRANSITIONS, CATEGORY_OPTIONAL_ACTIONS } from '../domain/source-repository.ts'
import type { Cursor, Refusal, SourceRepository, SourceTransitionAction } from '../domain/source-repository.ts'
import type { SourceService } from '../domain/source-service.ts'
import { MAY_PASS } from '../domain/fetch-reason.ts'
import type { AttributionMode, AuditCategory, User } from '../domain/types.ts'
import type { FeedContext } from '../domain/feed.ts'
import type { Service } from '../domain/service.ts'
import type { EventBus } from '../domain/bus.ts'
import type { Auth } from '../auth.ts'

function isString(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max
}

async function readJsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

// --- source-control plane validators ---

function isAttributionMode(v: unknown): v is AttributionMode {
  return v === 'single_publisher' || v === 'aggregate'
}

// Mirrors AuditCategory in types.ts (V1's narrowed set — the SQL CHECK is
// deliberately wider). Typed as AuditCategory[] so removing a union member
// fails typecheck here too.
const AUDIT_CATEGORIES: ReadonlyArray<AuditCategory> = ['spam', 'abuse', 'illegal_content', 'compromised_source', 'operator_policy', 'other']

// EXPORTED: logical-routes.ts's key-authed POST /admin-api/sources/:id/:action
// (phase 4 Task 4) imports this under an alias to validate `category` with
// this EXACT six-value list, matching its cookie-authed sibling below byte
// for byte. logical-routes.ts also has its own same-named, wider (8-value)
// isAuditCategory for the V3 moderation routes — the two must never be
// conflated, hence the alias at the import site rather than a bare re-export.
export function isAuditCategory(v: unknown): v is AuditCategory {
  return typeof v === 'string' && (AUDIT_CATEGORIES as readonly string[]).includes(v)
}

// normalizeSourceUrl signals a malformed/credentialed/oversized URL by throwing
// (Task 3's contract, not a result kind) — every other error still bubbles to
// app.onError. EXPORTED: logical-routes.ts's key-authed subscribe route (phase
// 3 task 2b) reuses this exact classifier rather than duplicating a real
// behavioral check that could drift (this file's own established
// duplicate-trivial/share-real-logic split — see jsonWrite above for the
// analogous share).
export function isBadSourceUrl(err: unknown): boolean {
  return err instanceof Error && err.message === 'source URL invalid'
}

// Blocked, not-subscribable and never-existed are ONE answer: a caller must
// not be able to tell them apart (design §4). Module-scope (moved here
// alongside establishFederation's hoist) and exported: the admin-tier
// key-authed `POST /admin-api/sources/:id/:action` (logical-routes.ts,
// phase 4 Task 4) reuses these exact objects rather than redeclaring the
// literals, so its 409 bodies stay byte-identical to this cookie-authed
// route's.
export const NEUTRAL_UNAVAILABLE = { error: 'source unavailable' }
export const IDEMPOTENCY_CONFLICT = { error: 'idempotency conflict' }
// Why nothing was subscribed. The reason is a code; web writes the sentence.
export function checkedAnswer(c: Context, r: Refusal): Response {
  if (r.kind === 'limited') return c.json({ error: r.error }, 429)
  const { check } = r
  return check.kind === 'failed'
    ? c.json({ error: 'this address cannot be subscribed to', reason: check.reason, status: check.status, canForce: MAY_PASS.has(check.reason), choices: [], more: false }, 422)
    : c.json({ error: 'choose a feed', reason: null, status: null, canForce: false, choices: check.choices.map(({ landedOn: _, hops: __, ...choice }) => choice), more: check.more }, 422)
}
export const NOT_YET = { error: 'available once your account is approved' }

// ONE federation handler for every caller (V4 §6: "no second code path") —
// same validator, same establishFederation call, same dispositions. Hoisted
// to module scope (phase 4 Task 4) so the admin-tier key-authed route can
// reuse it too; the `sourceService` it used to close over as `v2` is now an
// explicit 4th parameter instead.
export async function establishFederation(
  c: Context, actorId: string, actorKind: 'administrator' | 'operator_token', sourceService: SourceService,
): Promise<Response> {
  const body = await readJsonBody(c)
  if (!body) return c.json({ error: 'body invalid' }, 400)
  const { url, attributionMode, category, note, commandId } = body
  if (!isString(url, 1, 2048)) return c.json({ error: 'url invalid' }, 400)
  if (!isAttributionMode(attributionMode)) return c.json({ error: 'attributionMode invalid' }, 400)
  if (!isAuditCategory(category)) return c.json({ error: 'category invalid' }, 400)
  if (note !== undefined && note !== null && !isString(note, 0, 2000)) return c.json({ error: 'note invalid' }, 400)
  // The command id travels in the JSON body ONLY — never a header.
  if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
  let result
  try {
    result = await sourceService.establishFederation({
      url, attributionMode, category, note: typeof note === 'string' ? note : null,
      commandId, actorId, actorKind,
    })
  } catch (err) {
    if (isBadSourceUrl(err)) return c.json({ error: 'url invalid' }, 400)
    throw err
  }
  if (result.kind === 'established') return c.json({ source: result.source, federation: result.federation }, 201)
  if (result.kind === 'exists') return c.json({ error: 'federation already exists' }, 409)
  if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
  return c.json(NEUTRAL_UNAVAILABLE, 409)
}

const DEFAULT_PAGE_LIMIT = 50

// Shared query parsing for every v2 admin listing; the repository clamps the
// limit to 1..100 itself, so this only has to reject junk.
export function pageArgs(c: Context): { cursor: Cursor | undefined; limit: number } | Response {
  let cursor: Cursor | undefined
  const cursorRaw = c.req.query('cursor')
  if (cursorRaw !== undefined) {
    try {
      cursor = decodeCursor(cursorRaw)
    } catch {
      return c.json({ error: 'cursor invalid' }, 400)
    }
    if (typeof cursor?.createdAt !== 'string' || typeof cursor.id !== 'string') return c.json({ error: 'cursor invalid' }, 400)
  }
  const limitRaw = c.req.query('limit')
  if (limitRaw !== undefined && !Number.isInteger(Number(limitRaw))) return c.json({ error: 'limit invalid' }, 400)
  return { cursor, limit: limitRaw === undefined ? DEFAULT_PAGE_LIMIT : Number(limitRaw) }
}

export interface PushApi {
  websub?: (form: Record<string, string>) => Promise<{ status: 202 | 400 | 404 | 429; error?: string }>
  rsscloud?: (form: Record<string, string>, requesterIp: string | null) => Promise<{ status: 202 | 400 | 404 | 429; error?: string }>
}

export interface PushInApi {
  websubVerify: (token: string, query: Record<string, string>) => Promise<{ status: number; body: string }>
  websubDeliver: (token: string, body: string, signature: string | null) => Promise<number>
  rsscloudChallenge?: (url: string, challenge: string) => Promise<{ status: number; body: string }>
  rsscloudPing?: (url: string) => Promise<number>
}

// EXPORTED (V4 Task 3 review pin): this must stay EQUAL to
// `logical/acquisition.ts`'s BOUNDS.maxBodyBytes — a pushed document is accepted
// at exactly the size a polled one is, so unauthenticated-until-HMAC-verified
// input can never outrun the trusted fetch path. Not derived by import (the two
// bounds live in different layers — the HTTP layer here bounds a pushed body
// before it ever reaches the fetch module's own enforcement, and an import in
// either direction is awkward); instead `logical-bounds.test.ts` asserts the
// equality directly.
export const MAX_FAT_PING_BYTES = 5 * 1024 * 1024
const MAX_FORM_BYTES = 64 * 1024
// Authed JSON writes: cap the body before it is buffered. 512 KB clears the
// largest valid payload (100 000-char content is ≤ ~300 KB of UTF-8) with room
// to spare; every other write route carries only small fields.
const MAX_JSON_BYTES = 512 * 1024
const rejectOversized = (c: Context) => c.text('payload too large', 413)
// EXPORTED (rev 5 pin): logical-routes.ts (and V3+) composes the SAME authed-JSON
// body guard by import instead of redefining it.
export const jsonWrite = bodyLimit({ maxSize: MAX_JSON_BYTES, onError: rejectOversized })
export const formLimit = bodyLimit({ maxSize: MAX_FORM_BYTES, onError: rejectOversized })

// Frozen cross-vertical capability constants (spec §5.6). The journal cursor
// version is 1 (Task 2's journal.ts encodes version 1); the stream protocol
// version is 1 (Task 10 owns the SSE transport that consumes it). Exported so
// Task 10/11 reuse these exact values rather than magic numbers.
export const JOURNAL_CURSOR_VERSION = 1
export const STREAM_PROTOCOL_VERSION = 1

// Tab KEYS are hardcoded — core is a separate workspace and cannot import web's
// TABS; the keys are the contract, the default STRINGS live only in web.
// Module scope (not inside createApp): readTabOverrides below is the only thing
// that closes over it, and both are shared with the admin-tier read twin
// (logical-routes.ts's mountAdminApiRoutes).
const TAB_KEYS = ['local', 'federated', 'personal', 'public'] as const

export async function readTabOverrides(getSetting: (k: string) => Promise<string | undefined>) {
  const labels: Record<string, string | null> = {}
  const subtitles: Record<string, string | null> = {}
  for (const k of TAB_KEYS) {
    const l = await getSetting(`tab_label_${k}`)
    const s = await getSetting(`tab_subtitle_${k}`)
    labels[k] = l && l !== '' ? l : null
    subtitles[k] = s && s !== '' ? s : null
  }
  return { tabLabels: labels, tabSubtitles: subtitles }
}

// The admin's emergency stops. Unset means open. Enforced in post-limit.ts
// (guest_posting), auth.ts (registration) and link-cards/store.ts (link_cards).
export async function readSwitches(getSetting: (k: string) => Promise<string | undefined>) {
  return {
    guestPosting: (await getSetting('guest_posting')) !== 'off',
    approvalRequired: (await getSetting('approval')) !== 'off',
    registrationOpen: (await getSetting('registration')) !== 'closed',
    linkCards: (await getSetting('link_cards')) !== 'off',
  }
}

// How this instance presents itself in titles, link previews and cards. Null means
// "use the default"; the default strings live in web (and DEFAULT_SITE_NAME).
export async function readSite(getSetting: (k: string) => Promise<string | undefined>) {
  return {
    site: {
      name: (await getSetting('site_name')) || null,
      description: (await getSetting('site_description')) || null,
      imageUrl: (await getSetting('site_image_url')) || null,
    },
  }
}

const SITE_FIELDS = [['siteName', 'site_name', 40], ['siteDescription', 'site_description', 200], ['siteImageUrl', 'site_image_url', 2048]] as const

// { ok: pairs } to persist, or { error } to 400. Absent leaves a setting alone; '' clears it.
function validateSite(body: Record<string, unknown>): { ok: [string, string][] } | { error: string } {
  const pairs: [string, string][] = []
  for (const [field, key, max] of SITE_FIELDS) {
    const raw = body[field]
    if (raw === undefined) continue
    if (typeof raw !== 'string') return { error: `${field} invalid` }
    let v = raw.trim()
    if ((field === 'siteImageUrl' ? /[\x00-\x1F\x7F]/ : UNSEEN).test(v)) return { error: `${field} has invalid characters` }
    if (field === 'siteImageUrl' && v !== '') {
      // It ends up in a public tag: store the parsed form, never the typed one.
      const url = URL.canParse(v) ? new URL(v) : null
      if (url?.protocol !== 'https:' || url.username || url.password) return { error: `${field} must be an https address without a username or password` }
      v = url.href
    }
    if ([...v].length > max) return { error: `${field} too long` }
    pairs.push([key, v])
  }
  return { ok: pairs }
}

// ponytail: deps.bus kept dead in the type to avoid touching every createApp
// call site; remove when a call site changes anyway.
export function createApp(deps: { service: Service; bus: EventBus; token: string; auth: Auth; users: UserDirectory; feeds?: FeedContext; pushApi?: PushApi; pushInApi?: PushInApi; mailEnabled?: boolean; adminEmails?: ReadonlySet<string>; websub?: string; pushIn?: boolean; pollSeconds?: number; sources: { service: SourceService; repo: SourceRepository }; logical: LogicalRouteDeps; cards?: Cards; profiles?: ProfileTools; webmentions?: WebmentionRouteDeps }): Hono {
  const { service, token, sources } = deps
  const feeds: FeedContext = deps.feeds ?? { publicUrl: null, hubUrl: null, rssCloud: false }
  const mailEnabled = deps.mailEnabled ?? true
  const adminEmails = deps.adminEmails ?? new Set<string>()
  const websubMode = deps.websub ?? 'off'
  const pushInEnabled = deps.pushIn ?? false
  const pollSeconds = deps.pollSeconds ?? 60
  const app = new Hono()
  const authed = sessionAuth(deps.auth, deps.users, adminEmails)
  const limits = createWriteLimits(service)
  const isTombstoned = (url: string): boolean => deps.logical.store.isTombstoned(url)
  const profileTools = deps.profiles ?? createProfileTools({ profiles: service.profiles, isTombstoned, publicUrl: feeds.publicUrl })
  // Their websites must link to the new address now.
  const onRename = (userId: string): void => void profileTools.checker.check(userId, service.profiles.get(userId).links.map((l) => l.url))

  app.onError((err, c) => {
    if (err instanceof DomainError) return c.json({ error: err.message }, 400)
    console.error(err)
    return c.json({ error: 'internal error' }, 500)
  })

  app.get('/health', (c) => c.json({ ok: true }))

  // A name somebody gave up: all its addresses lead to the new one, so feed readers and
  // other sites keep following. Not to be cached: the name may be taken back.
  app.use('/users/:handle/*', async (c, next) => {
    const to = c.req.method === 'GET' || c.req.method === 'HEAD' ? service.people.movedTo(c.req.param('handle').toLowerCase()) : null
    if (!to) return next()
    const { pathname, search } = new URL(c.req.url)
    c.header('cache-control', 'no-cache')
    return c.redirect(`/users/${to}${pathname.slice(pathname.indexOf('/', '/users/'.length))}${search}`, 301)
  })

  // Public instance display-config (internal web→core; NOT exposed via Caddy's
  // @core matcher). Sits outside the /admin/* gate so guests' layout can read it.
  // TAB_KEYS itself is module-scope (above), shared with readTabOverrides.
  type TabKey = (typeof TAB_KEYS)[number]
  const isTabKey = (k: string): k is TabKey => (TAB_KEYS as readonly string[]).includes(k)
  const CONTROL_CHARS = /[\x00-\x1F\x7F]/ // reject newlines + control chars (break nav/h2 layout)

  // Returns { ok: pairs } to persist, or { error } to 400. `''` is a valid clear.
  function validateTabCopy(
    input: unknown,
    prefix: 'tab_label_' | 'tab_subtitle_',
    max: number
  ): { ok: [string, string][] } | { error: string } {
    if (input == null) return { ok: [] }
    if (typeof input !== 'object') return { error: `${prefix} invalid` }
    const pairs: [string, string][] = []
    for (const [k, raw] of Object.entries(input as Record<string, unknown>)) {
      if (!isTabKey(k)) return { error: `unknown tab key ${k}` }
      if (typeof raw !== 'string') return { error: `${prefix}${k} invalid` }
      const v = raw.trim()
      if (v !== '' && CONTROL_CHARS.test(v)) return { error: `${prefix}${k} has invalid characters` }
      if (v.length > max) return { error: `${prefix}${k} too long` }
      pairs.push([`${prefix}${k}`, v])
    }
    return { ok: pairs }
  }

  app.get('/instance/config', async (c) => {
    const nn = (v: string | undefined) => (v && v !== '' ? v : null)
    const labels: Record<string, string | null> = {}
    const subtitles: Record<string, string | null> = {}
    for (const k of TAB_KEYS) {
      labels[k] = nn(await service.getSetting(`tab_label_${k}`))
      subtitles[k] = nn(await service.getSetting(`tab_subtitle_${k}`))
    }
    return c.json({ mailEnabled, ...(await readSwitches((k) => service.getSetting(k))), ...(await readSite((k) => service.getSetting(k))), tabs: { labels, subtitles } })
  })

  // Web discovers the source model before it picks an API path. V1 is retired,
  // so the answer is constant — but `sourceModelV2` stays in the payload: it is
  // a wire contract web still reads.
  app.get('/capabilities', (c) => c.json(
    { sourceModelV2: true, model: 'logical-v2', journalCursorVersion: JOURNAL_CURSOR_VERSION, streamProtocolVersion: STREAM_PROTOCOL_VERSION },
  ))

  // --- ordinary read + feed surface ---
  mountLogicalReadRoutes(app, { store: deps.logical.store, auth: deps.auth, users: deps.users, service, feeds, webmentions: deps.webmentions })

  // --- link preview cards (public) ---
  mountCardRoutes(app, {
    store: deps.logical.store, service,
    cards: deps.cards ?? createCards({ loadPhoto: ownPictures(service, feeds.publicUrl, createPhotoLoader({ isTombstoned })) }),
  })

  // --- key-authed personal API (phase 2) ---
  mountPersonalApiRoutes(app, { store: deps.logical.store, auth: deps.auth, users: deps.users, service, sourceService: sources.service, limits, onRename })

  // F-2: without a configured mailer, refuse the routes that would create an
  // unverifiable account (or send mail we cannot send) — up front, so no
  // limbo row is ever written. GET flows (verify/reset links) are unaffected.
  const MAIL_GATED = new Set(['/api/auth/sign-up/email', '/api/auth/sign-in/magic-link', '/api/auth/request-password-reset'])
  app.on('POST', [...MAIL_GATED], (c) => {
    if (mailEnabled) return deps.auth.handler(c.req.raw)
    return c.json({ error: 'email accounts are not available on this instance' }, 503)
  })

  app.on(['GET', 'POST'], '/api/auth/*', (c) => deps.auth.handler(c.req.raw))

  // `pictures: [{ id, alt }]`, uploaded before. Left out: no change.
  async function readPictures(c: Context, v: unknown, postId?: string): Promise<PictureRef[] | undefined | Response> {
    if (v === undefined) return undefined
    if (c.get('sessionIsAnonymous') !== false) return c.json({ error: 'registration required' }, 403)
    const { perPost } = await readPictureLimits((k) => service.getSetting(k))
    const refs = pictureRefs(v, PICTURE_LIMITS.perPost.max)
    if (!refs) return c.json({ error: 'pictures invalid' }, 400)
    // A post keeps what it had under an older, higher limit.
    if (refs.length > Math.max(perPost, postId ? service.pictures.count(postId) : 0)) return c.json({ error: `at most ${perPost} pictures in one post` }, 400)
    return refs
  }

  app.post('/posts', authed, limits.posts, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { content, inReplyTo, answers, replyPage } = body
    if (!isString(content, 1, 100000)) return c.json({ error: 'content invalid' }, 400)
    if (inReplyTo !== undefined && !isString(inReplyTo, 1, 64)) return c.json({ error: 'inReplyTo invalid' }, 400)
    // The id of a webmention response to that post.
    if (answers !== undefined && (!isString(answers, 1, 64) || inReplyTo === undefined)) return c.json({ error: 'answers invalid' }, 400)
    let replyTarget
    if (typeof inReplyTo === 'string') {
      // Under v2 the target may be a remote logical item with no posts row —
      // resolveReplyTarget accepts what ordinary reads can show.
      replyTarget = await service.resolveReplyTarget(inReplyTo)
      if (!replyTarget) return c.json({ error: 'unknown post' }, 404)
    }
    let answered
    if (answers !== undefined && replyTarget) {
      const page = deps.webmentions?.publicUrl ? deps.webmentions.store.shownPage(answers, replyTarget.id) : undefined
      if (!page) return c.json({ error: 'unknown response' }, 404)
      answered = { id: answers, page }
    }
    const me = c.get('coreUser')
    let page: ReplyPage | undefined
    if (replyPage !== undefined) {
      const { card, url } = (replyPage ?? {}) as { card?: unknown; url?: unknown }
      if (inReplyTo !== undefined) return c.json({ error: 'replyPage invalid' }, 400)
      if (c.get('sessionIsAnonymous') !== false) return c.json({ error: 'registration required' }, 403)
      if (isString(card, 1, 64)) {
        // The address comes from the card, and nothing the card says comes from the browser.
        const read = service.pageCards.ofReader(card, me.id)
        if (!read) return c.json({ error: 'that page has to be read again' }, 409)
        page = { url: read.url, cardId: card }
      } else {
        const u = pageAddress(url)
        if (!u || (feeds.publicUrl && siteOf(u.href) === siteOf(feeds.publicUrl))) return c.json({ error: 'replyPage invalid' }, 400)
        page = { url: u.href, cardId: null }
      }
    }
    const pictures = await readPictures(c, body.pictures)
    if (pictures instanceof Response) return pictures
    const result = await service.submitPost(me, content, replyTarget, answered, page, pictures)
    if (result.kind === 'held') return c.json({ held: true }, 202)
    if (result.kind === 'full') return c.json({ error: 'You already have 10 posts waiting for review.' }, 409)
    if (result.kind === 'too_long') return c.json({ error: 'Until your account is approved, a post can have at most 10,000 characters.' }, 400)
    // local post — never carries reply-context (h-feed ingest only); no gate needed
    return c.json({ post: result.post }, 201)
  })

  app.patch('/posts/:id', authed, limits.posts, jsonWrite, async (c) => {
    const me = c.get('coreUser')
    const post = await service.getPost(c.req.param('id'))
    if (!post) return c.json({ error: 'unknown post' }, 404)
    if (post.source !== 'local' || post.authorId !== me.id) return c.json({ error: 'not editable' }, 403)
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { content } = body
    if (!isString(content, 1, 100000)) return c.json({ error: 'content invalid' }, 400)
    const pictures = await readPictures(c, body.pictures, post.id)
    if (pictures instanceof Response) return pictures
    const entry = await service.editLocalPost(post, content, me, pictures)
    // A post deleted under this edit refuses it — same status
    // as the ownership check above, since both are "you may not edit this".
    if ('error' in entry) return c.json({ error: 'not editable' }, 403)
    // local post — never carries reply-context (h-feed ingest only); no gate needed
    return c.json({ post: entry }, 200)
  })

  // Cookie-authed twin of personal.ts's key-authed DELETE /me/posts/:id, same
  // ownership rule. Admins remove OTHERS' posts via DELETE /admin/posts/:id;
  // this route is only ever the author acting on their own post.
  app.delete('/posts/:id', authed, async (c) => {
    const me = c.get('coreUser')
    const post = await service.getPost(c.req.param('id'))
    if (!post) return c.json({ error: 'unknown post' }, 404)
    if (post.source !== 'local' || post.authorId !== me.id) return c.json({ error: 'not deletable' }, 403)
    const result = await service.deletePost(post.id, { kind: 'author' })
    if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown post' : 'not a local post' }, result.error === 'unknown' ? 404 : 409)
    return c.json({ ok: true }, 200)
  })

  async function resolveUser(handleRaw: string): Promise<import('../domain/types.ts').User | undefined> {
    return service.getUserByHandle(handleRaw.toLowerCase())
  }

  // A public lookup that still lets a waiting person find themselves.
  async function resolvePublicUser(c: Context, handleRaw: string): Promise<User | undefined> {
    const user = await resolveUser(handleRaw)
    if (!user || service.people.isVisible(user.id)) return user
    const session = await deps.auth.api.getSession({ headers: c.req.raw.headers })
    return session && user.authUserId === session.user.id ? user : undefined
  }

  app.get('/me', authed, async (c) => c.json({
    user: c.get('coreUser'), isAnonymous: c.get('sessionIsAnonymous'), isAdmin: c.get('isAdmin'),
    isWaiting: !service.people.isVisible(c.get('coreUser').id),
    linkCards: c.get('sessionIsAnonymous') || service.linkCards.shownTo(c.get('coreUser').id),
    pictures: c.get('sessionIsAnonymous') ? null : await readPictureLimits((k) => service.getSetting(k)).then(({ perPost, maxMb }) => ({ perPost, maxMb })),
    waitingResponses: deps.webmentions?.store.countWaiting(c.get('coreUser').id) ?? 0,
    forYouNew: c.get('sessionIsAnonymous') ? null : forYouNew(deps.logical.store, c.get('coreUser').id),
  }))
  app.get('/me/held-posts', authed, (c) => c.json({ posts: service.people.showHeld(c.get('coreUser').id) }))
  app.delete('/me/held-posts/:id', authed, (c) =>
    service.people.deleteHeld(c.get('coreUser').id, c.req.param('id') ?? '') ? c.json({ ok: true }) : c.json({ error: 'unknown post' }, 404))

  mountPictureRoutes(app, { service, authed })
  mountProfileRoutes(app, { service, authed, tools: profileTools, publicUrl: feeds.publicUrl })

  const visibleItem = (id: string): boolean => deps.logical.store.replyTargetVisible(id)
  const { fetchPage, fetchJson, fetchPicture } = profileTools
  mountPageCardRoutes(app, {
    service, authed, visibleItem,
    lookUp: createPageLookup({
      publicUrl: feeds.publicUrl, cards: service.pageCards, visibleItem, itemsAt: (page) => deps.logical.store.itemsAt(page),
      fetchPage, fetchJson, fetchPicture, readCard: readPageCard,
    }),
  })

  // One gate for the whole admin surface — every /admin/* route is admin-only by
  // construction, so a new one can't ship ungated by forgetting the guard. Must
  // precede the /admin/* handlers to run before them.
  app.use('/admin/*', authed, requireAdmin())
  mountReviewRoutes(app, { service, adminEmails })

  // Registered AFTER the /admin/* gate above, not merged into the
  // mountPersonalApiRoutes call earlier in this function — Hono's
  // middleware is registration-order dependent (verified live during
  // planning), so a route registered before this gate would never be
  // gated by it, admin-tier or not.
  mountAdminApiRoutes(app, {
    auth: deps.auth, users: deps.users, adminEmails,
    service, sourceRepo: sources.repo, sourceService: sources.service, logicalStore: deps.logical.store,
    feeds, websubMode, pushInEnabled, mailEnabled, pollSeconds,
  })

  // --- logical acquisition admin routes ---
  // Registered here — after the /admin/* gate (so they inherit authed +
  // requireAdmin) and BEFORE the /admin/sources/:id/:action transition handler
  // below, so `/admin/sources/:id/refresh` matches the refresh route, not the
  // transition matrix.
  mountLogicalRoutes(app, deps.logical)
  mountLinkCardRoutes(app, { service, sources: sources.repo, authed }) // after the /admin/* gate

  // --- source-control plane routes ---
  // Registered after the /admin/* gate, so the admin routes inherit it.
  // NEUTRAL_UNAVAILABLE/IDEMPOTENCY_CONFLICT are module scope now (above,
  // beside establishFederation's hoist) — reused here rather than
  // redeclared.
  const v2 = sources.service
  const v2repo = sources.repo

  app.post('/me/subscriptions', authed, registeredOnly(), limits.follows, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { url, commandId } = body
    if (!isString(url, 1, 2048)) return c.json({ error: 'url invalid' }, 400)
    if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
    if (body.check !== undefined && typeof body.check !== 'boolean') return c.json({ error: 'check invalid' }, 400)
    let result
    try {
      result = await v2.subscribeByUrl(c.get('coreUser'), url, commandId, { check: body.check !== false })
    } catch (err) {
      if (isBadSourceUrl(err)) return c.json({ error: 'url invalid' }, 400)
      throw err
    }
    switch (result.kind) {
      case 'source': {
        const subscription = result.subscription
        // Pending answers the neutral payload ONLY — never the owner
        // projection, which would leak that the source is under review.
        if (subscription.subscriptionState !== 'active') {
          return c.json({ subscription: 'pending', message: 'This source is awaiting review.' }, result.created ? 202 : 200)
        }
        return c.json({ subscription }, result.created ? 201 : 200)
      }
      case 'local':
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
  })

  app.delete('/me/subscriptions/:sourceId', authed, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body || !isString(body.commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
    const result = await v2.unsubscribe(c.get('coreUser').id, c.req.param('sourceId') ?? '', body.commandId)
    if (result.kind === 'unknown') return c.json({ error: 'unknown subscription' }, 404)
    if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
    // sourceRemoved is deliberately NOT surfaced: whether the source row
    // survived is a function of governance/federation/retention, which an
    // ordinary DTO never reveals.
    return c.json({ ok: true }, 200)
  })

  app.post('/me/subscriptions/:sourceId/find', authed, registeredOnly(), jsonWrite, async (c) => {
    const result = await v2.findAgain(c.get('coreUser').id, c.req.param('sourceId') ?? '')
    switch (result.kind) {
      case 'works':
        return c.json({ works: true })
      case 'waiting':
        return c.json(NOT_YET, 403)
      case 'unknown':
        return c.json({ error: 'unknown subscription' }, 404)
      default:
        return checkedAnswer(c, result)
    }
  })

  // 1 MB bound for an OPML import; the command id travels as a header because
  // the body is XML, not JSON.
  app.post('/me/follows/opml', authed, registeredOnly(), limits.follows, bodyLimit({ maxSize: 1024 * 1024, onError: rejectOversized }), async (c) => {
    const commandId = c.req.header('x-rsc-command-id')
    if (!isString(commandId, 1, 200)) return c.json({ error: 'commandId invalid' }, 400)
    const result = await v2.importOpml(c.get('coreUser'), await c.req.text(), commandId)
    if ('kind' in result) return result.kind === 'waiting' ? c.json(NOT_YET, 403) : c.json(IDEMPOTENCY_CONFLICT, 409)
    return c.json(result, 200)
  })

  app.get('/me/following', authed, async (c) => c.json(await v2.ownerFollowing(c.get('coreUser').id)))

  app.get('/users/:handle/follows', async (c) => {
    const user = await resolvePublicUser(c, c.req.param('handle') ?? '')
    if (!user) return c.json({ error: 'unknown user' }, 404)
    return c.json({ following: await v2.publicFollowing(user.id) })
  })

  app.get('/users/:handle/stats', async (c) => {
    const user = await resolvePublicUser(c, c.req.param('handle') ?? '')
    if (!user) return c.json({ error: 'unknown user' }, 404)
    const [posts, followers, following] = await Promise.all([
      service.countPostsByAuthor(user.id),
      service.countFollowers(user.id),
      v2.publicFollowing(user.id).then((f) => f.length)
    ])
    // `kind` lets the caller decide whether these counts are meaningful at all:
    // `posts` only ever reflects LOCAL rows in `posts` (a remote/aggregate
    // author's items live in logical_items_v2, never here), so a remote
    // user's posts count is always 0 regardless of how much they've actually
    // published — the UI gates on this rather than showing a fabricated/known-wrong number.
    return c.json({ posts, followers, following, kind: user.kind, displayName: user.displayName, profile: publicProfile(service, user.id) })
  })

  app.get('/users/:handle/following.opml', async (c) => {
    const user = await resolvePublicUser(c, c.req.param('handle') ?? '')
    if (!user) return c.json({ error: 'unknown user' }, 404)
    // publicFollowing filters to active subscriptions on allowed sources in
    // SQL, so nothing else can reach the export.
    const entries = await v2.publicFollowing(user.id)
    // buildFollowingOpml reads only kind/displayName/handle/feedUrl; the v2
    // projection carries no other User field, hence the cast.
    const following = entries.map((e) =>
      e.kind === 'local'
        ? { kind: 'local', handle: e.handle, displayName: e.displayName }
        : { kind: 'remote', displayName: e.displayName, feedUrl: e.url },
    ) as unknown as User[]
    return c.body(buildFollowingOpml(user.displayName, following, feeds.publicUrl), 200, { 'content-type': 'text/xml; charset=utf-8' })
  })

  app.get('/admin/sources', async (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    const filter = c.req.query('filter')
    if (filter !== undefined && filter !== 'instance' && filter !== 'feed' && filter !== 'governance' && filter !== 'orphan') return c.json({ error: 'filter invalid' }, 400)
    const q = c.req.query('q')
    if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
    return c.json(await v2repo.listSourceSummaries(args.cursor, args.limit, filter, q))
  })

  app.get('/admin/sources/:id', async (c) => {
    const detail = await v2repo.getSourceDetail(c.req.param('id') ?? '')
    if (!detail) return c.json({ error: 'unknown source' }, 404)
    const linkCards = service.linkCards.ownSwitch(detail.source.id)
    // Only whether its instance is what switches it off; the site's own switch is not told here.
    const linkCardsOffBy = linkCards && !service.linkCards.feedOn(detail.source.id) ? 'instance' : null
    return c.json({ ...detail, linkCards, linkCardsOffBy })
  })

  app.get('/admin/sources/:id/subscriptions', async (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json(await v2repo.listSourceSubscriptions(c.req.param('id') ?? '', args.cursor, args.limit))
  })

  app.get('/admin/sources/:id/audit', async (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json(await v2repo.listSourceAudit(c.req.param('id') ?? '', args.cursor, args.limit))
  })

  // Before the /admin/sources/:id/:action catch-all below,
  // which would answer 'action invalid' for it.
  app.post('/admin/sources/:id/delete', jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body || !isString(body.commandId, 1, 200) || typeof body.block !== 'boolean') return c.json({ error: 'body invalid' }, 400)
    const id = c.req.param('id') ?? ''
    const actorId = c.get('coreUser').id
    const command = { actorScope: 'administrator' as const, actorId, commandId: body.commandId, requestFingerprint: fingerprintRequest(['delete', id, actorId, String(body.block)]) }
    const result = await v2repo.deleteSource({ command, sourceId: id, block: body.block, now: new Date().toISOString() })
    if (result.kind === 'deleted') return c.json(result)
    if (result.kind === 'unknown') return c.json({ error: 'unknown source' }, 404)
    if (result.kind === 'conflict') return c.json(IDEMPOTENCY_CONFLICT, 409)
    return c.json({ error: 'This author’s posts arrive with their instance. Delete or block the instance instead.' }, 409)
  })

  // Task 5 (instance-governed-members): same empty-not-404 posture as the two
  // siblings above — a non-instance id (no approved federation relationship)
  // is Task 2's F2 gate, applied inside listSourceMembers.
  app.get('/admin/sources/:id/members', async (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json(await v2repo.listSourceMembers(c.req.param('id') ?? '', args.cursor, args.limit))
  })

  // establishFederation itself is module scope now (hoisted above,
  // beside isBadSourceUrl) — both routes below just pass v2 explicitly as
  // its 4th parameter instead of it closing over a local binding.
  app.post('/admin/sources', jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    const { id } = c.get('coreUser')
    if (body && isString(body.url, 1, 2048)) {
      const refused = await v2.checkInstance(id, body.url).catch((err) => { if (isBadSourceUrl(err)) return null; throw err })
      if (refused) return checkedAnswer(c, refused)
    }
    return establishFederation(c, id, 'administrator', v2) // Hono keeps the parsed body
  })

  // The ops-token compatibility route (V4 spec §6). Bearer-only: an admin
  // session carries no bearer header and gets 401 here, and on every
  // /admin/* route a bearer-only request has no better-auth session, so
  // sessionAuth answers 401 before requireAdmin's 403 is reachable (V1
  // review Finding 3). Since the v1 retirement deleted POST /users and
  // DELETE /users/:handle, this is now the operator token's ONLY reach into
  // the API — see RUNNING.md's RSC_TOKEN row. NOT part of the public Caddy
  // exposure set: operators call core internally. The actor id is a stable
  // NON-SECRET fingerprint of the token; the raw token is never stored or
  // returned.
  const opsActorId = `ops:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`
  app.post('/ops/sources/federation', bearerAuth(token), jsonWrite, (c) => establishFederation(c, opsActorId, 'operator_token', v2))

  app.post('/admin/sources/:id/:action', jsonWrite, async (c) => {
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
    const result = await v2.transition({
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
    const detail = await v2repo.getSourceDetail(id)
    if (!detail) return c.json({ error: 'unknown source' }, 404)
    const axes = { operation: detail.source.operation, governance: detail.source.governance, federation: detail.federationStatus }
    if (SOURCE_TRANSITIONS[action](axes) === null) return c.json({ error: 'invalid transition' }, 409)
    return c.json(IDEMPOTENCY_CONFLICT, 409)
  })

  app.get('/admin/overview', (c) => c.json({
    counts: service.instanceStats(true),
    federation: { websub: websubMode, rssCloud: feeds.rssCloud, pushIn: pushInEnabled, publicUrl: feeds.publicUrl },
    mailEnabled,
    adminEmails: [...adminEmails],
    scheduler: deps.logical.store.schedulerStats({ now: new Date().toISOString(), pollSeconds }),
  }))

  app.get('/admin/users', (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json(service.listUsers(args.cursor, args.limit))
  })

  app.get('/admin/settings', async (c) =>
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
    }))

  app.patch('/admin/settings', jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const { maxSubsPerUser, maxRemoteItemsPerSource, maxRemoteItemAgeDays, feedItemLimit, fetchHistoryDays: historyDays, guestPosting, registrationOpen, approvalRequired, linkCards } = body
    // maxSubsPerUser: 0 disables subscribing entirely (existing convention).
    if (!(typeof maxSubsPerUser === 'number' && Number.isInteger(maxSubsPerUser) && maxSubsPerUser >= 0)) {
      return c.json({ error: 'maxSubsPerUser invalid' }, 400)
    }
    // maxRemoteItemsPerSource / maxRemoteItemAgeDays: 0 means unlimited, NOT disabled --
    // a different meaning of 0 than maxSubsPerUser's, kept intentionally separate.
    if (!(typeof maxRemoteItemsPerSource === 'number' && Number.isInteger(maxRemoteItemsPerSource) && maxRemoteItemsPerSource >= 0)) {
      return c.json({ error: 'maxRemoteItemsPerSource invalid' }, 400)
    }
    if (!(typeof maxRemoteItemAgeDays === 'number' && Number.isInteger(maxRemoteItemAgeDays) && maxRemoteItemAgeDays >= 0)) {
      return c.json({ error: 'maxRemoteItemAgeDays invalid' }, 400)
    }
    // feedItemLimit: how many items each RSS/JSON feed renders. Minimum 1 --
    // unlike the settings above, 0 has no useful meaning for a feed.
    if (!(typeof feedItemLimit === 'number' && Number.isInteger(feedItemLimit) && feedItemLimit >= 1)) {
      return c.json({ error: 'feedItemLimit invalid' }, 400)
    }
    // Optional, like the tab fields: absent leaves the setting as it is.
    if (historyDays !== undefined && !(typeof historyDays === 'number' && Number.isInteger(historyDays)
      && historyDays >= FETCH_HISTORY_DAYS.min && historyDays <= FETCH_HISTORY_DAYS.max)) return c.json({ error: 'fetchHistoryDays invalid' }, 400)
    if (guestPosting !== undefined && typeof guestPosting !== 'boolean') return c.json({ error: 'guestPosting invalid' }, 400)
    if (registrationOpen !== undefined && typeof registrationOpen !== 'boolean') return c.json({ error: 'registrationOpen invalid' }, 400)
    if (approvalRequired !== undefined && typeof approvalRequired !== 'boolean') return c.json({ error: 'approvalRequired invalid' }, 400)
    if (linkCards !== undefined && typeof linkCards !== 'boolean') return c.json({ error: 'linkCards invalid' }, 400)
    const pictureLimits = { perPost: body.picturesPerPost, maxMb: body.pictureMaxMb, spaceMb: body.pictureSpaceMb }
    for (const k of ['perPost', 'maxMb', 'spaceMb'] as const) if (pictureLimits[k] !== undefined && !inRange(k, pictureLimits[k])) return c.json({ error: `picture limit invalid: ${k}` }, 400)
    const labelResult = validateTabCopy(body.tabLabels, 'tab_label_', 24)
    if ('error' in labelResult) return c.json({ error: labelResult.error }, 400)
    const subtitleResult = validateTabCopy(body.tabSubtitles, 'tab_subtitle_', 120)
    if ('error' in subtitleResult) return c.json({ error: subtitleResult.error }, 400)
    const siteResult = validateSite(body)
    if ('error' in siteResult) return c.json({ error: siteResult.error }, 400)
    await service.setSetting('max_subs_per_user', String(maxSubsPerUser))
    await service.setSetting('max_remote_items_per_source', String(maxRemoteItemsPerSource))
    await service.setSetting('max_remote_item_age_days', String(maxRemoteItemAgeDays))
    await service.setSetting('feed_item_limit', String(feedItemLimit))
    if (historyDays !== undefined) await service.setSetting('fetch_history_days', String(historyDays))
    for (const k of ['perPost', 'maxMb', 'spaceMb'] as const) if (pictureLimits[k] !== undefined) await service.setSetting(PICTURE_LIMITS[k].key, String(pictureLimits[k]))
    if (guestPosting !== undefined) await service.setSetting('guest_posting', guestPosting ? 'on' : 'off')
    if (registrationOpen !== undefined) await service.setSetting('registration', registrationOpen ? 'open' : 'closed')
    if (approvalRequired !== undefined) await service.setSetting('approval', approvalRequired ? 'on' : 'off')
    if (linkCards !== undefined) await service.setSetting('link_cards', linkCards ? 'on' : 'off')
    for (const [k, v] of [...labelResult.ok, ...subtitleResult.ok, ...siteResult.ok]) await service.setSetting(k, v)
    return c.json({ maxSubsPerUser, maxRemoteItemsPerSource, maxRemoteItemAgeDays, feedItemLimit, linkCards }, 200)
  })

  app.delete('/admin/users/:handle', async (c) => {
    const result = await service.deleteLocalAccount(c.req.param('handle') ?? '')
    if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown user' : 'not a local account' }, result.error === 'unknown' ? 404 : 409)
    return c.json({ ok: true }, 200)
  })

  app.delete('/admin/posts/:id', jsonWrite, async (c) => {
    const b = await readRemovalBody(c)
    if (b instanceof Response) return b
    const result = await service.deletePost(c.req.param('id') ?? '', { kind: 'administrator', category: b.category, note: b.note })
    if ('error' in result) return c.json({ error: result.error === 'unknown' ? 'unknown post' : 'not a local post' }, result.error === 'unknown' ? 404 : 409)
    return c.json({ ok: true }, 200)
  })

  app.patch('/me', authed, limits.renames, jsonWrite, async (c) => {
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
      }, { isAdmin: c.get('isAdmin') })
      if (user.handle !== c.get('coreUser').handle) onRename(user.id)
      return c.json({ user })
    } catch (err) {
      if (err instanceof HandleTakenError) return c.json({ error: 'handle already taken' }, 409)
      throw err
    }
  })

  app.post('/me/follows', authed, limits.follows, jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    if (!body || !isString(body.handle, 1, 64)) return c.json({ error: 'handle invalid' }, 400)
    const target = await resolvePublicUser(c, body.handle)
    if (!target) return c.json({ error: 'unknown user' }, 404)
    await service.addFollow(c.get('coreUser'), target)
    return c.json({ ok: true }, 200)
  })

  app.delete('/me/follows/:target', authed, async (c) => {
    const target = await resolveUser(c.req.param('target') ?? '')
    if (!target) return c.json({ error: 'unknown user' }, 404)
    await service.removeFollow(c.get('coreUser').id, target)
    return c.json({ ok: true }, 200)
  })

  // Connected instances: approved federation instances from the governance
  // plane. Public read.
  app.get('/peers', async (c) => {
    const feds = await sources.repo.listApprovedFederationSources()
    const peers: { handle: string; displayName: string; feedUrl: string }[] = []
    for (const f of feds) {
      let host: string
      try {
        host = new URL(f.canonicalUrl).host
      } catch {
        continue
      }
      peers.push({ handle: host, displayName: host, feedUrl: f.canonicalUrl })
    }
    return c.json({ peers })
  })

  if (deps.webmentions) {
    mountWebmentionRoutes(app, deps.webmentions)
    mountModerationRoutes(app, deps.webmentions, authed, limits.responses) // after the /admin/* gate
  }

  mountPeopleRoutes(app, { store: deps.logical.store, publicUrl: feeds.publicUrl, authed })
  mountForYouRoutes(app, { store: deps.logical.store, authed })

  app.post('/hub', formLimit, async (c) => {
    if (!deps.pushApi?.websub) return c.json({ error: 'not found' }, 404)
    const parsed = await c.req.parseBody()
    const form = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string')) as Record<string, string>
    const result = await deps.pushApi.websub(form)
    return c.json(result.error ? { error: result.error } : { ok: true }, result.status)
  })

  app.post('/rsscloud/pleaseNotify', formLimit, async (c) => {
    if (!deps.pushApi?.rsscloud) return c.json({ error: 'not found' }, 404)
    const parsed = await c.req.parseBody()
    const form = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string')) as Record<string, string>
    const requesterIp = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null
    const result = await deps.pushApi.rsscloud(form, requesterIp)
    return c.json(result.error ? { error: result.error } : { ok: true }, result.status)
  })

  app.get('/websub/callback/:token', async (c) => {
    if (!deps.pushInApi) return c.json({ error: 'not found' }, 404)
    const query: Record<string, string> = {}
    for (const [k, v] of Object.entries(c.req.query())) if (typeof v === 'string') query[k] = v
    const r = await deps.pushInApi.websubVerify(c.req.param('token') ?? '', query)
    return c.text(r.body, r.status as 200 | 404)
  })

  app.post('/websub/callback/:token', bodyLimit({ maxSize: MAX_FAT_PING_BYTES, onError: rejectOversized }), async (c) => {
    if (!deps.pushInApi) return c.json({ error: 'not found' }, 404)
    const body = await c.req.text()
    const status = await deps.pushInApi.websubDeliver(c.req.param('token') ?? '', body, c.req.header('x-hub-signature') ?? null)
    return c.json({ ok: status === 202 }, status as 202 | 404)
  })

  app.get('/rsscloud/notify', async (c) => {
    if (!deps.pushInApi?.rsscloudChallenge) return c.json({ error: 'not found' }, 404)
    const r = await deps.pushInApi.rsscloudChallenge(c.req.query('url') ?? '', c.req.query('challenge') ?? '')
    return c.text(r.body, r.status as 200 | 404)
  })

  app.post('/rsscloud/notify', bodyLimit({ maxSize: MAX_FORM_BYTES, onError: rejectOversized }), async (c) => {
    if (!deps.pushInApi?.rsscloudPing) return c.json({ error: 'not found' }, 404)
    const parsed = await c.req.parseBody()
    const url = typeof parsed.url === 'string' ? parsed.url : ''
    const status = await deps.pushInApi.rsscloudPing(url)
    return c.json({ ok: true }, status as 200)
  })

  return app
}
