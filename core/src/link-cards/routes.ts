// The pictures of link cards, and what switches cards off (spec 2026-12-30-link-cards §4, §5).
// The site's switch is part of /admin/settings.
import type { Hono, MiddlewareHandler } from 'hono'
import { jsonWrite } from '../api/app.ts'
import { registeredOnly } from '../api/auth.ts'
import type { SourceRepository } from '../domain/source-repository.ts'
import type { Service } from '../domain/service.ts'
import type { LogicalReader } from '../logical/store.ts'

// The /admin/* routes here are gated only if this is mounted after the /admin/* gate.
export function mountLinkCardRoutes(app: Hono, { store, service, sources, authed }: {
  store: LogicalReader
  service: Service
  sources: SourceRepository
  authed: MiddlewareHandler
}): void {
  const cards = service.linkCards

  // Read as an anonymous visitor: a hidden post, a removed card and a switched-off feed answer
  // like a post that never was.
  app.get('/link-cards/:itemId/picture.jpg', (c) => {
    const id = c.req.param('itemId')
    const item = store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))
    const jpeg = item?.linkCard?.picture ? cards.picture(id) : null
    if (!jpeg) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(jpeg), 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=600', 'x-content-type-options': 'nosniff' })
  })

  app.delete('/posts/:id/link-card', authed, registeredOnly(), async (c) => {
    const post = await service.getPost(c.req.param('id') ?? '')
    if (!post) return c.json({ error: 'unknown post' }, 404)
    if (post.source !== 'local' || post.authorId !== c.get('coreUser').id) return c.json({ error: 'not your post' }, 403)
    return cards.remove(post.id) ? c.json({ ok: true }) : c.json({ error: 'no card' }, 404)
  })

  app.delete('/admin/items/:id/link-card', (c) =>
    cards.remove(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'no card' }, 404))

  app.put('/me/link-cards', authed, registeredOnly(), jsonWrite, async (c) => {
    const body = await c.req.json().catch(() => null) as { show?: unknown } | null
    if (typeof body?.show !== 'boolean') return c.json({ error: 'show invalid' }, 400)
    cards.setShownTo(c.get('coreUser').id, body.show)
    return c.json({ ok: true })
  })

  app.put('/admin/sources/:id/link-cards', jsonWrite, async (c) => {
    const body = await c.req.json().catch(() => null) as { on?: unknown } | null
    if (typeof body?.on !== 'boolean') return c.json({ error: 'on invalid' }, 400)
    const id = c.req.param('id') ?? ''
    if (!await sources.getSourceDetail(id)) return c.json({ error: 'unknown source' }, 404)
    cards.setFeed(id, body.on)
    return c.json({ ok: true })
  })
}
