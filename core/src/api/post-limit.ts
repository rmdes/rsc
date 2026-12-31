import type { MiddlewareHandler } from 'hono'
import type { Service } from '../domain/service.ts'
import { fixedWindow, type FixedWindow } from '../fixed-window.ts'

const WINDOW_MS = 10 * 60_000
const PER_GUEST = 5
// Guests are free to create, so a per-guest limit alone bounds nothing. Accepted
// cost: a flood can use this up and silence other guests; accounts are unaffected.
const ALL_GUESTS = 30
const PER_ACCOUNT = 30

interface WriteLimit { windowMs: number; perGuest: number; allGuests: number; perAccount: number; error: string }

// Slots are taken before the write, not counted after it, so parallel requests cannot
// all pass the check first. A refused write gives its slots back.
function writeLimit(l: WriteLimit): MiddlewareHandler {
  const perGuest = fixedWindow(l.windowMs, l.perGuest)
  const allGuests = fixedWindow(l.windowMs, l.allGuests)
  const perAccount = fixedWindow(l.windowMs, l.perAccount)
  return async (c, next) => {
    const id = c.get('coreUser').id
    // Unset on key-authed routes: only registered users can hold a key.
    const guest = c.get('sessionIsAnonymous') === true
    const taken: [FixedWindow, string][] = []
    const release = () => { for (const [w, key] of taken) w.release(key) }
    for (const [w, key] of (guest ? [[perGuest, id], [allGuests, '']] : [[perAccount, id]]) as [FixedWindow, string][]) {
      if (!w.take(key)) {
        release()
        return c.json({ error: l.error }, 429)
      }
      taken.push([w, key])
    }
    await next()
    if (!c.res.ok) release()
  }
}

const HOUR_MS = 60 * 60_000

// ONE set per app, mounted on the cookie routes AND the key routes, so they share a
// budget. Follows and renames each make every open page reload its timeline.
export function createWriteLimits(service: Pick<Service, 'getSetting' | 'bareAct'>) {
  const posts = writeLimit({ windowMs: WINDOW_MS, perGuest: PER_GUEST, allGuests: ALL_GUESTS, perAccount: PER_ACCOUNT, error: 'too many posts; try again in a few minutes' })
  // Likes, reposts and bookmarks: nobody reaches this by hand. Guests have none.
  const acts = writeLimit({ windowMs: WINDOW_MS, perGuest: 0, allGuests: 0, perAccount: 300, error: 'too many likes, reposts and bookmarks; try again in a few minutes' })
  return {
    acts,
    // On deleting a post: taking one of those back counts as well, or it could be done for ever.
    takingBack: (async (c, next) => (service.bareAct(c.req.param('id') ?? '') ? acts(c, next) : next())) as MiddlewareHandler,
    posts: (async (c, next) => {
      if (c.get('sessionIsAnonymous') === true && (await service.getSetting('guest_posting')) === 'off') {
        return c.json({ error: 'guest posting is off on this site; log in to post' }, 403)
      }
      return posts(c, next)
    }) as MiddlewareHandler,
    renames: writeLimit({ windowMs: HOUR_MS, perGuest: 5, allGuests: 60, perAccount: 5, error: 'too many name changes; try again in an hour' }),
    follows: writeLimit({ windowMs: HOUR_MS, perGuest: 60, allGuests: 60, perAccount: 60, error: 'too many follows; try again in an hour' }),
    // Deciding about webmentions. Enough to go through a full list of 200; guests have none.
    responses: writeLimit({ windowMs: HOUR_MS, perGuest: 0, allGuests: 0, perAccount: 300, error: 'too many changes; try again in an hour' }),
  }
}
export type WriteLimits = ReturnType<typeof createWriteLimits>
