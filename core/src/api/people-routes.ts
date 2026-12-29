import type { Hono } from 'hono'
import type { LogicalReader } from '../logical/store.ts'

// Public. Connected sites read /people as /api/v1/people, through web's proxy.
export function mountPeopleRoutes(app: Hono, { store, publicUrl }: { store: LogicalReader; publicUrl: string | null }): void {
  app.get('/people', (c) => c.json({ people: store.snapshot((tx) => tx.peoplePublic()) }, 200, { 'cache-control': 'public, max-age=300' }))

  // Someone on a connected site, from what is stored: nothing is asked of that site.
  app.get('/people/:host/:handle', (c) => {
    const host = c.req.param('host').toLowerCase()
    const handle = c.req.param('handle').toLowerCase()
    const person = store.snapshot((tx) => tx.mutualPeople(publicUrl, new Date().toISOString()))
      .find((p) => p.handle === handle && new URL(p.origin).host === host)
    return person ? c.json({ ...person, site: host }) : c.json({ error: 'unknown user' }, 404)
  })
}
