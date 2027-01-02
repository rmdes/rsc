import type { Hono, MiddlewareHandler } from 'hono'
import type { LogicalReader, LogicalStore } from '../logical/store.ts'
import type { Leave, Somebody } from '../logical/numbers.ts'
import { normalizeUtc, type ForYouEntry } from '../logical/projector.ts'
import type { NetworkStore } from '../networks/store.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'
import { readJsonBody } from './logical-routes/shared.ts'
import { createRows } from './rows-below.ts'

const PAGE = 30

// One line for all who did the same with a post. count: with those whom a network only counts. said: of an event.
export type ActsLine = Omit<NonNullable<ForYouEntry['acts']>, 'newestId'> & { count: number; people: Somebody[]; said?: { yes: number; maybe: number; no: number } }

// Mentions of the member, replies to them, and who liked, reposted or bookmarked their posts or answered their events (specs
// 2026-12-29-mentions §5 and 2027-01-02-for-you-acts). Reading changes nothing: web loads a page as soon as somebody points at its link.
export function mountForYouRoutes(app: Hono, { store, networks, authed }: { store: LogicalStore; networks?: Pick<NetworkStore, 'fromNetworks'>; authed: MiddlewareHandler }): void {
  const rows = createRows({ store, networks })

  // With the people of the lines. One that has nobody left, or cannot be read, is left out.
  function withPeople(entries: ForYouEntry[], userId: string) {
    let leave: Leave | undefined
    return entries.flatMap(({ acts, ...e }): (Omit<ForYouEntry, 'acts'> & { acts?: ActsLine })[] => {
      if (!acts) return [e]
      const { does, newest, newestId } = acts, post = e.yours!.id, last = { id: newestId, name: newest }
      try {
        leave ??= store.leaving(userId)
        const told = does === 'rsvp' ? rows.goers(post, leave, last) : rows.one(post, does, leave, last)
        return told ? [{ ...e, acts: { does, newest, count: told.count, people: told.people, ...('said' in told && { said: told.said }) } }] : []
      } catch (err) {
        console.error('a line in "For you" failed:', err)
        return []
      }
    })
  }

  app.get('/me/for-you', authed, registeredOnly(), (c) => {
    const userId = c.get('coreUser').id
    const page = store.snapshot((tx) => tx.projectForYou({ userId, before: c.req.query('before') ?? null, limit: PAGE, acts: true }))
    return c.json({ ...page, entries: withPeople(page.entries, userId) })
  })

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
