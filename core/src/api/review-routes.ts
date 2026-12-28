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
