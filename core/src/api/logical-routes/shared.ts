import type { Context } from 'hono'
import { decodeCursor } from '../../domain/cursor.ts'
import type { TimelineCursorV2 } from '../../logical/types.ts'
import type { AuditCategory } from '../../domain/types.ts'

// Cross-group helpers/constants shared by two or more of the
// logical-routes/{write,read,personal,admin,public} route groups. Seeded by
// the logical-routes.ts split (Task 1); later tasks may promote more symbols
// here as the `tsc` gate demands.

export const MODEL = 'logical-v2'
export const NEUTRAL_404 = { model: MODEL, error: 'source unavailable' }

export function isString(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max
}
// More than a page of posts, or than one can have channels.
const MAX_IDS = 200
export const idList = (v: unknown): string[] | null => (Array.isArray(v) && v.length <= MAX_IDS && v.every((x) => isString(x, 1, 64)) ? v : null)
export async function readJsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

export const FEED_LIMIT = 50

export function clampLimit(raw: string | undefined): number {
  if (raw === undefined) return FEED_LIMIT
  const n = Number(raw)
  return Number.isInteger(n) ? Math.max(1, Math.min(100, n)) : FEED_LIMIT
}

// Shared ?before= decode for every TimelineCursorV2-paginated read (its
// consumers in read.ts (GET /timeline) and personal.ts (the GET /me/* routes)):
// the tuple codec's raw [timelineSortAt, logicalItemId] pair mapped onto the
// cursor shape, or the single 'invalid' answer on any malformed input.
export function decodeBeforeCursor(c: Context): TimelineCursorV2 | null | 'invalid' {
  const beforeRaw = c.req.query('before')
  if (beforeRaw === undefined) return null
  const dec = decodeCursor(beforeRaw)
  if (!dec || dec.tuple.length !== 2) return 'invalid'
  return { version: 1, timelineSortAt: dec.tuple[0], logicalItemId: dec.tuple[1] }
}

// A generous ceiling, not a tight one — this exists to bound unbounded
// growth from a scripted rate-limit-bypass loop (the apiKey plugin's
// 300/hr limit is stored and evaluated per KEY ROW, not per user), not to
// constrain a real integration author who legitimately wants a handful of
// scoped keys. Counted separately per configId ('user' vs 'admin' tier).
// Exported so auth.ts's reject-anon-api-key-create hook (the gate on
// better-auth's own REST /api-key/create, final-review Finding: this app's
// two in-process cap checks below don't cover that endpoint) can enforce the
// same ceiling without a duplicated literal.
export const MAX_API_KEYS_PER_USER = 20

// Same auth.api erasure this file already works around for apiKeyAuth's
// verifyApiKey cast (api/auth.ts) — createApiKey needs its own narrow slice.
// REAL FINDING (found by hitting the live REST endpoint, not from any plan):
// better-auth's real create-api-key handler
// (node_modules/@better-auth/api-key/dist/index.mjs) throws
// SERVER_ONLY_PROPERTY whenever `permissions` is set AND `ctx.request ||
// ctx.headers` is truthy — true for EVERY call that reaches the plugin's own
// /api-key/create REST endpoint, including a same-origin server-to-server
// fetch from the web app. permissions can only be set through this
// in-process auth.api.createApiKey call (no headers/request on the input),
// matching the shape Task 1's own smoke test already used. This is why key
// creation needs its own core route instead of the web layer calling
// /api/auth/api-key/create directly like list/delete do.
export interface ApiKeyCreation {
  createApiKey(input: {
    body: { configId?: string; userId?: string; name?: string; permissions?: Record<string, string[]> }
  }): Promise<{ id: string; key: string; name: string | null; prefix: string | null }>
}

// The eight administrator-selectable values of the NINE-value TS AuditCategory
// (V3 moderation's hide/restore/purge/unblock vocabulary — 'migration_review'
// is system-only and never accepted from a route). Homed here, not in
// write.ts alone, so DELETE /admin/posts/:id (app.ts) and
// /admin-api/posts/:id (admin.ts) validate against this SAME list rather than
// app.ts's own narrower six-value source-governance isAuditCategory.
export const AUDIT_CATEGORIES: ReadonlyArray<AuditCategory> = ['spam', 'abuse', 'illegal_content', 'compromised_source', 'operator_policy', 'false_positive', 'remediated', 'other']
export function isAuditCategory(v: unknown): v is AuditCategory {
  return typeof v === 'string' && (AUDIT_CATEGORIES as readonly string[]).includes(v)
}

// The removal body for DELETE /admin/posts/:id and /admin-api/posts/:id:
// {category, note?} — the same moderation vocabulary as hide/restore's
// ModBody (write.ts), but WITHOUT commandId: post removal has no idempotency
// ledger (service.deletePost's 404/409 guards are its only outcomes, no
// conflict path to replay against).
export type RemovalBody = { category: AuditCategory; note: string | null }
export async function readRemovalBody(c: Context): Promise<RemovalBody | Response> {
  const body = await readJsonBody(c)
  if (!body || !isAuditCategory(body.category)) return c.json({ error: 'category invalid' }, 400)
  if (body.note !== undefined && body.note !== null && !isString(body.note, 0, 2000)) return c.json({ error: 'note invalid' }, 400)
  return { category: body.category, note: typeof body.note === 'string' ? body.note : null }
}
