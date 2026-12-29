import type { Hono, MiddlewareHandler } from 'hono'
import type { LogicalReader } from '../logical/store.ts'
import { registeredOnly } from './auth.ts'

// /people is public. Connected sites read /people as /api/v1/people, through web's proxy.
export function mountPeopleRoutes(app: Hono, { store, publicUrl, authed }: { store: LogicalReader; publicUrl: string | null; authed: MiddlewareHandler }): void {
  // Up to 4 MB that anyone may ask for, so it is put together once a minute at most.
  let kept: { body: string; at: number } | null = null
  app.get('/people', (c) => {
    if (!kept || performance.now() - kept.at >= 60_000) {
      kept = { body: JSON.stringify({ people: store.snapshot((tx) => tx.peoplePublic()) }), at: performance.now() }
    }
    return c.body(kept.body, 200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' })
  })

  // Someone on a connected site, from what is stored: nothing is asked of that site.
  app.get('/people/:host/:handle', (c) => {
    const host = c.req.param('host').toLowerCase()
    const handle = c.req.param('handle').toLowerCase()
    const person = store.snapshot((tx) => tx.mutualPeople(publicUrl, new Date().toISOString()))
      .find((p) => p.handle === handle && new URL(p.origin).host === host)
    return person ? c.json({ ...person, site: host }) : c.json({ error: 'unknown user' }, 404)
  })

  // The list behind `@` in the composer. `post`: the post being edited, whose names keep
  // their people.
  app.get('/me/people', authed, registeredOnly(), (c) => {
    const q = c.req.query('q') ?? ''
    if (q.length < 1 || q.length > 64) return c.json({ error: 'q invalid' }, 400)
    const people = store.snapshot((tx) => tx.findPeople({ q, postId: c.req.query('post'), authorId: c.get('coreUser').id, publicUrl, now: new Date().toISOString() }))
    return people ? c.json({ people }) : c.json({ error: 'unknown post' }, 404)
  })

  // What the edit form shows: names, where saving makes the same links again.
  app.get('/me/posts/:id/text', authed, (c) => {
    const content = store.snapshot((tx) => tx.editableText({ postId: c.req.param('id'), authorId: c.get('coreUser').id, publicUrl, now: new Date().toISOString() }))
    return content === undefined ? c.json({ error: 'unknown post' }, 404) : c.json({ content })
  })
}
