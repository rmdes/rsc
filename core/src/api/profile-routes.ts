import type { Context, Hono, MiddlewareHandler } from 'hono'
import { createPhotoFetcher, type PhotoAnswer } from '../cards/photo.ts'
import { squarePicture } from '../cards/draw.ts'
import { createPageFetcher, type PageAnswer } from '../domain/fetch-page.ts'
import type { PageProfile } from '../domain/hcard.ts'
import { MAX_LINKS, PROFILE_LIMITS, UNSEEN, validateProfile, type PublicProfile } from '../domain/profile.ts'
import { readPageProfile } from '../domain/read-page.ts'
import { samePage } from '../domain/same-page.ts'
import type { Service } from '../domain/service.ts'
import { createLinkChecker } from '../domain/verify-links.ts'
import { fixedWindow } from '../fixed-window.ts'
import { jpegUri, type SqliteProfiles } from '../storage/profiles-sqlite.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'

// What reaches the web for profiles. One per process: the link checker's hourly limit and
// queue are its own, and server.ts sweeps with the same one.
export interface ProfileTools {
  fetchPage: (url: string) => Promise<PageAnswer>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  checker: ReturnType<typeof createLinkChecker>
}
export function createProfileTools({ profiles, isTombstoned, publicUrl }: {
  profiles: SqliteProfiles
  isTombstoned: (url: string) => boolean
  publicUrl: string | null
}): ProfileTools {
  const fetchPage = createPageFetcher({ isTombstoned })
  return { fetchPage, fetchPicture: createPhotoFetcher({ isTombstoned }, { minBytes: 0 }), checker: createLinkChecker({ profiles, fetchPage, readPageProfile, publicUrl }) }
}

export function publicProfile(service: Service, userId: string): PublicProfile {
  const { updatedAt: _, ...profile } = service.profiles.get(userId)
  return profile
}

const HOUR_MS = 3_600_000
const NO_CARD = 'No h-card found on that page. You can fill in the form.'
const MAX_NAME = 200 // UTF-16 units, as PATCH /me counts them

// An address as people type it: "ann.example" means https. Null: not usable at all.
function typedAddress(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s || s.length > 2048) return null
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
}

function cut(v: string | null, max: number, size = (_ch: string): number => 1): string {
  let out = '', n = 0
  for (const ch of v ?? '') {
    if (UNSEEN.test(ch)) continue
    n += size(ch)
    if (n > max) break
    out += ch
  }
  return out.trim()
}

// What a page says about its owner, as a save would accept it. Null: nothing usable.
function draftOf({ card, relMe }: PageProfile, page: string, ownHost: string | null) {
  const links: string[] = []
  const add = (url: string): void => {
    if (links.length === MAX_LINKS) return
    const v = validateProfile({ bio: '', role: '', pronouns: '', place: '', links: [url] }, ownHost)
    if ('ok' in v && !links.some((l) => samePage(l, v.ok.links[0]))) links.push(v.ok.links[0])
  }
  if (!card) {
    for (const url of relMe) add(url)
    if (links.length === 0) return null
    links.length = 0
  }
  for (const url of card?.links ?? [page, ...relMe]) add(url)
  return {
    name: cut(card?.name ?? null, MAX_NAME, (ch) => ch.length),
    bio: cut(card?.bio ?? null, PROFILE_LIMITS.bio),
    role: cut(card?.role ?? null, PROFILE_LIMITS.role),
    pronouns: cut(card?.pronouns ?? null, PROFILE_LIMITS.pronouns),
    place: cut(card?.place ?? null, PROFILE_LIMITS.place),
    links,
  }
}

export function mountProfileRoutes(app: Hono, { service, authed, tools, publicUrl }: {
  service: Service
  authed: MiddlewareHandler
  tools: ProfileTools
  publicUrl: string | null
}): void {
  const { fetchPage, fetchPicture, checker } = tools
  const ownHost = publicUrl && new URL(publicUrl).host

  // Slots are never given back, unlike writeLimit's: a refused save or import may already
  // have made a request to an address the person chose.
  const limited = (error: string, take: (userId: string) => boolean): MiddlewareHandler => async (c, next) =>
    take(c.get('coreUser').id) ? next() : c.json({ error }, 429)
  const saves = fixedWindow(HOUR_MS, 30)
  const imports = fixedWindow(HOUR_MS, 10)
  const allImports = fixedWindow(HOUR_MS, 60)

  // A picture of up to 5 MB stays in memory while it waits for its turn to be drawn.
  const busy = new Set<string>()
  const oneAtATime: MiddlewareHandler = async (c, next) => {
    const { id } = c.get('coreUser')
    if (busy.has(id)) return c.json({ error: 'your last save or import is still running; try again in a moment' }, 429)
    busy.add(id)
    try {
      await next()
    } finally {
      busy.delete(id)
    }
  }

  const readBody = async (c: Context): Promise<Record<string, unknown> | null> => c.req.json().catch(() => null)

  async function loadPicture(url: string): Promise<PhotoAnswer> {
    const photo = await fetchPicture(url)
    if ('why' in photo) return photo
    try {
      return { ok: await squarePicture(photo.ok) }
    } catch {
      return { why: 'that picture could not be read' }
    }
  }

  app.get('/me/profile', authed, registeredOnly(), (c) => {
    const { id } = c.get('coreUser')
    return c.json({ profile: publicProfile(service, id), picture: service.profiles.pictureUri(id) })
  })

  app.put('/me/profile', authed, registeredOnly(), limited('too many saves; try again in an hour', (id) => saves.take(id)), oneAtATime, jsonWrite, async (c) => {
    const body = await readBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const fields = validateProfile(body, ownHost)
    if ('error' in fields) {
      const field = (['bio', 'role', 'pronouns', 'place'] as const).find((f) => fields.error.startsWith(`${f} `)) ?? 'links'
      return c.json({ error: fields.error, field }, 400)
    }
    let picture: Buffer | null | undefined = body.pictureUrl === null ? null : undefined
    if (body.pictureUrl !== undefined && body.pictureUrl !== null) {
      const url = typedAddress(body.pictureUrl)
      if (!url) return c.json({ error: 'pictureUrl invalid', field: 'pictureUrl' }, 400)
      const answer = await loadPicture(url)
      if ('why' in answer) return c.json({ error: answer.why, field: 'pictureUrl' }, 400)
      picture = answer.ok
    }
    const { id } = c.get('coreUser')
    // An admin may have deleted the account while the picture was on its way.
    if (service.profiles.handleOf(id) === undefined) return c.json({ error: 'unknown user' }, 404)
    const { check } = service.profiles.save(id, fields.ok, picture, new Date().toISOString())
    if (check.length > 0) void checker.check(id, check) // never rejects
    return c.json({ profile: publicProfile(service, id) })
  })

  // A person's own slot goes first, so that someone out of slots uses none of everyone's.
  app.post('/me/profile/import', authed, registeredOnly(), limited('too many imports; try again in an hour', (id) => imports.take(id) && allImports.take()), oneAtATime, jsonWrite, async (c) => {
    const body = await readBody(c)
    if (!body) return c.json({ error: 'body invalid' }, 400)
    const url = typedAddress(body.url)
    if (!url) return c.json({ error: 'url invalid' }, 400)
    const answer = await fetchPage(url)
    if (answer.kind === 'gone') return c.json({ error: 'there is no page at that address' }, 400)
    if (answer.kind !== 'page') return c.json({ error: answer.why }, 400)
    const found = await readPageProfile(answer.html, answer.url).catch(() => null)
    if (!found) return c.json({ error: 'that page could not be read' }, 400)
    const draft = draftOf(found, answer.url, ownHost)
    if (!draft) return c.json({ error: NO_CARD }, 400)
    // A picture that fails is left out, address too: with it the draft could not be saved.
    const photo = found.card?.photo ?? null
    const picture = photo ? await loadPicture(photo) : null
    const jpeg = picture && 'ok' in picture ? picture.ok : null
    return c.json({ draft: { ...draft, pictureUrl: jpeg && photo, picturePreview: jpeg && jpegUri(jpeg) }, found: found.card ? 'card' : 'links' })
  })

  app.get('/users/:handle/profile', async (c) => {
    const user = await service.getPublicUser(c.req.param('handle').toLowerCase())
    if (user?.kind !== 'local') return c.json({ error: 'unknown user' }, 404)
    return c.json({ handle: user.handle, displayName: user.displayName, profile: publicProfile(service, user.id) })
  })

  app.get('/users/:handle/avatar.jpg', async (c) => {
    const user = await service.getPublicUser(c.req.param('handle').toLowerCase())
    const picture = user && service.profiles.picture(user.id)
    if (!picture) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(picture.jpeg), 200, {
      'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff',
    })
  })
}
