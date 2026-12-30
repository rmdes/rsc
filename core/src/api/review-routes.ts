import type { Context, Hono } from 'hono'
import type { Service } from '../domain/service.ts'
import { normalizeDomain, normalizeEmail, type BanKind } from '../domain/bans.ts'
import { jsonWrite, pageArgs } from './app.ts'

const refused = (c: Context, error: string) =>
  error === 'unknown' ? c.json({ error: 'unknown person' }, 404) : c.json({ error: 'not a local account' }, 409)

// Mounted after app.use('/admin/*', authed, requireAdmin()), which gates every route here.
export function mountReviewRoutes(app: Hono, deps: { service: Service; adminEmails: ReadonlySet<string> }): void {
  const { service } = deps

  app.get('/admin/review', (c) => {
    // The number in the admin menu, on every admin page: no list, no pictures.
    if (c.req.query('count') === '1') return c.json({ items: [], nextCursor: null, total: service.people.countReview() })
    const args = pageArgs(c)
    if (args instanceof Response) return args
    return c.json({ ...service.people.listReview({ ...args, registeredOnly: c.req.query('who') === 'registered' }), total: service.people.countReview() })
  })

  app.post('/admin/review/:id/approve', jsonWrite, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { handle?: unknown; displayName?: unknown; postIds?: unknown; profileUpdatedAt?: unknown } | null
    if (!body || typeof body.handle !== 'string' || typeof body.displayName !== 'string'
      || !Array.isArray(body.postIds) || !body.postIds.every((p) => typeof p === 'string')
      || (body.profileUpdatedAt !== null && typeof body.profileUpdatedAt !== 'string')) return c.json({ error: 'body invalid' }, 400)
    const r = await service.approvePerson({ userId: c.req.param('id') ?? '', handle: body.handle, displayName: body.displayName, postIds: body.postIds, profileUpdatedAt: body.profileUpdatedAt })
    if (r.kind === 'unknown') return refused(c, r.kind)
    if (r.kind === 'changed') return c.json({ error: 'This person changed their name or profile, or posted again. Look again before approving.' }, 409)
    return c.json({ published: r.published, dropped: r.dropped })
  })

  app.delete('/admin/review/guests', (c) => c.json({ deleted: service.deleteWaitingGuests() }))

  app.get('/admin/people', (c) => {
    const args = pageArgs(c)
    if (args instanceof Response) return args
    const q = c.req.query('q')
    if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
    return c.json(service.listUsers(args.cursor, args.limit, { people: true, q }))
  })

  app.get('/admin/people/:id', (c) => {
    const detail = service.personDetail(c.req.param('id') ?? '')
    return detail ? c.json(detail) : refused(c, 'unknown')
  })

  app.delete('/admin/people/:id', async (c) => {
    const r = await service.deletePerson(c.req.param('id') ?? '', { feeds: c.req.query('feeds') === '1' })
    if ('error' in r) return refused(c, r.error)
    return c.json({ ok: true })
  })

  app.delete('/admin/people/:id/profile', async (c) => {
    const r = await service.removeProfile(c.req.param('id'))
    return 'error' in r ? refused(c, r.error) : c.json({ ok: true })
  })

  const isAdminAddress = (email: string) => [...deps.adminEmails].some((a) => normalizeEmail(a) === normalizeEmail(email))

  app.post('/admin/people/:id/ban', jsonWrite, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { domain?: unknown; feeds?: unknown } | null
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const id = c.req.param('id') ?? ''
    const email = service.people.emailOfPerson(id)
    if (email && isAdminAddress(email)) return c.json({ error: 'an admin cannot be banned' }, 409)
    const r = await service.banPerson(id, body.domain === true, { feeds: body.feeds === true })
    if ('error' in r) return refused(c, r.error)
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
}
