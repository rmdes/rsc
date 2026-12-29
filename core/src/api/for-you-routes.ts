import type { Hono, MiddlewareHandler } from 'hono'
import type { LogicalReader, LogicalStore } from '../logical/store.ts'
import { normalizeUtc } from '../logical/projector.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'
import { readJsonBody } from './logical-routes/shared.ts'

const PAGE = 30

// Mentions of the member and replies to them (spec 2026-12-29-mentions, §5). Reading changes
// nothing: web loads a page as soon as somebody points at its link.
export function mountForYouRoutes(app: Hono, { store, authed }: { store: LogicalStore; authed: MiddlewareHandler }): void {
  app.get('/me/for-you', authed, registeredOnly(), (c) =>
    c.json(store.snapshot((tx) => tx.projectForYou({ userId: c.get('coreUser').id, before: c.req.query('before') ?? null, limit: PAGE }))))

  app.post('/me/for-you/seen', authed, registeredOnly(), jsonWrite, async (c) => {
    const asOf = (await readJsonBody(c))?.asOf
    // Exactly as the page gave it: times are compared as text.
    if (typeof asOf !== 'string' || asOf.length !== 24 || normalizeUtc(asOf) !== asOf) return c.json({ error: 'asOf invalid' }, 400)
    store.markForYouSeen({ userId: c.get('coreUser').id, asOf, now: new Date().toISOString() })
    return c.body(null, 204)
  })
}

// The number in the menu comes with every page: it must not take the page down.
export function forYouNew(store: LogicalReader, userId: string): number | null {
  try {
    return store.snapshot((tx) => tx.countForYou(userId))
  } catch (err) {
    console.error('counting "For you" failed:', err)
    return null
  }
}
