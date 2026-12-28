import type { MiddlewareHandler } from 'hono'
import type { Service } from '../domain/service.ts'
import { fixedWindow, type FixedWindow } from '../fixed-window.ts'

const WINDOW_MS = 10 * 60_000
const PER_GUEST = 5
// Guests are free to create, so a per-guest limit alone bounds nothing. Accepted
// cost: a flood can use this up and silence other guests; accounts are unaffected.
const ALL_GUESTS = 30
const PER_ACCOUNT = 30

// The gate on writing content: creating or editing a post or reply. ONE instance,
// mounted after auth on the cookie routes AND the key routes, so they share a budget.
export function postLimit(service: Pick<Service, 'getSetting'>): MiddlewareHandler {
  const perGuest = fixedWindow(WINDOW_MS, PER_GUEST)
  const allGuests = fixedWindow(WINDOW_MS, ALL_GUESTS)
  const perAccount = fixedWindow(WINDOW_MS, PER_ACCOUNT)
  return async (c, next) => {
    // Unset on key-authed routes: only registered users can hold a key.
    const guest = c.get('sessionIsAnonymous') === true
    if (guest && (await service.getSetting('guest_posting')) === 'off') {
      return c.json({ error: 'guest posting is off on this site; log in to post' }, 403)
    }
    const id = c.get('coreUser').id
    const taken: [FixedWindow, string][] = []
    const release = () => { for (const [w, key] of taken) w.release(key) }
    // Taken before the write, not counted after it, so parallel requests cannot
    // all pass the check first. A refused write gives its slot back.
    for (const [w, key] of (guest ? [[perGuest, id], [allGuests, '']] : [[perAccount, id]]) as [FixedWindow, string][]) {
      if (!w.take(key)) {
        release()
        return c.json({ error: 'too many posts; try again in a few minutes' }, 429)
      }
      taken.push([w, key])
    }
    await next()
    if (!c.res.ok) release()
  }
}
