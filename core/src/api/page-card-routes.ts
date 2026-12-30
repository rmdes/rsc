import type { Hono, MiddlewareHandler } from 'hono'
import type { createPageLookup } from '../domain/page-lookup.ts'
import type { Service } from '../domain/service.ts'
import { jpegUri } from '../storage/profiles-sqlite.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'

// The pages that members answer (spec 2026-12-30-reply-to-any-page).
export function mountPageCardRoutes(app: Hono, { service, authed, lookUp, visibleItem }: {
  service: Service
  authed: MiddlewareHandler
  lookUp: ReturnType<typeof createPageLookup>
  visibleItem: (id: string) => boolean
}): void {
  const uri = (jpeg: Buffer | null | undefined): string | null => (jpeg ? jpegUri(jpeg) : null)

  app.post('/me/page-cards', authed, registeredOnly(), jsonWrite, async (c) => {
    const body = await c.req.json().catch(() => null) as { url?: unknown } | null
    if (typeof body?.url !== 'string') return c.json({ error: 'url invalid' }, 400)
    const { id } = c.get('coreUser')
    const found = await lookUp({ id, waits: !service.people.isVisible(id) }, body.url).catch((err) => {
      // An admin may have deleted the account while the page was read.
      if (service.profiles.handleOf(id) === undefined) return null
      throw err
    })
    if (!found) return c.json({ error: 'unknown user' }, 404)
    if (found.kind !== 'card') return c.json(found)
    // Inside the answer: until a post uses the card, its pictures have no address.
    const pictures = service.pageCards.pictures(found.card.id)
    return c.json({ ...found, authorPhoto: uri(pictures?.author), picture: uri(pictures?.picture) })
  })

  for (const which of ['author', 'picture'] as const) {
    app.get(`/page-cards/:id/${which}.jpg`, (c) => {
      const id = c.req.param('id') ?? ''
      const jpeg = service.pageCards.posts(id).some(visibleItem) ? service.pageCards.pictures(id)?.[which] : null
      if (!jpeg) return c.json({ error: 'not found' }, 404)
      return c.body(new Uint8Array(jpeg), 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=600', 'x-content-type-options': 'nosniff' })
    })
  }
}
