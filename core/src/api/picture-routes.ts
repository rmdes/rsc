import type { Hono, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { fitPicture, isReadable } from '../cards/draw.ts'
import type { Service } from '../domain/service.ts'
import { fixedWindow } from '../fixed-window.ts'
import { PICTURE_LIMITS, readPictureLimits } from '../storage/pictures-sqlite.ts'
import { registeredOnly } from './auth.ts'

const MB = 1024 * 1024
const HOUR_MS = 60 * 60_000
const MAX_OPEN = 3 // uploads in memory at once, for everyone together
const WAITING_SPACE = 20 * MB // for somebody nobody has approved yet

export type PictureStored = { id: string } | { error: string; status: 400 | 403 | 409 | 413 | 429 }
export type StorePicture = (userId: string, bytes: Buffer) => Promise<PictureStored>
const tooLarge = (mb: number) => ({ error: `that picture is too large: at most ${mb} MB` })

// The one way in for the bytes of a picture, from a form or an app: with the same limits, and drawn anew.
export function createPictureStore(service: Service): { store: StorePicture; oneOfFew: MiddlewareHandler; upTo: MiddlewareHandler } {
  const uploads = fixedWindow(HOUR_MS, 40)
  let open = 0
  return {
    oneOfFew: async (c, next) => {
      if (open >= MAX_OPEN) return c.json({ error: 'RSC is busy with other pictures. Try again in a moment.' }, 503, { 'retry-after': '5' })
      open++
      try {
        await next()
      } finally {
        open--
      }
    },
    upTo: bodyLimit({ maxSize: PICTURE_LIMITS.maxMb.max * MB, onError: (c) => c.json(tooLarge(PICTURE_LIMITS.maxMb.max), 413) }),
    async store(id, bytes) {
      const limits = await readPictureLimits((k) => service.getSetting(k))
      if (limits.perPost === 0) return { error: 'pictures are off on this site', status: 403 }
      // Taken for good, also by what is refused: opening a picture is the work.
      if (!uploads.take(id)) return { error: 'too many pictures; try again in an hour', status: 429 }
      const space = service.people.isVisible(id) ? limits.spaceMb * MB : Math.min(limits.spaceMb * MB, WAITING_SPACE)
      const full = { error: 'there is no more room for your pictures; delete some first', status: 409 } as const
      if (service.pictures.usedBytes(id) >= space) return full
      if (bytes.length > limits.maxMb * MB) return { ...tooLarge(limits.maxMb), status: 413 }
      if (!(await isReadable(bytes))) return { error: 'that is no picture RSC can read (JPEG, PNG, WebP or GIF, at most 16 megapixels)', status: 400 }
      const picture = service.pictures.add(id, await fitPicture(bytes), space, new Date().toISOString())
      return picture ? { id: picture } : full
    },
  }
}

export function mountPictureRoutes(app: Hono, { service, authed, pictures }: { service: Service; authed: MiddlewareHandler; pictures: ReturnType<typeof createPictureStore> }): void {

  // The bytes of one picture. A post takes it by its id afterwards.
  app.post('/me/pictures', authed, registeredOnly(), pictures.oneOfFew, pictures.upTo, async (c) => {
    const got = await pictures.store(c.get('coreUser').id, Buffer.from(await c.req.arrayBuffer()))
    return 'id' in got ? c.json(got, 201) : c.json({ error: got.error }, got.status)
  })

  app.get('/me/held-pictures/:id', authed, (c) => {
    const jpeg = service.pictures.heldJpeg(c.req.param('id') ?? '', c.get('isAdmin') ? null : c.get('coreUser').id)
    if (!jpeg) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(jpeg), 200, { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
  })

  app.get('/pictures/:id', (c) => {
    const jpeg = service.pictures.publicJpeg(c.req.param('id'))
    if (!jpeg) return c.json({ error: 'not found' }, 404)
    // An hour at most: a deleted picture must go from other sites too.
    return c.body(new Uint8Array(jpeg), 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' })
  })
}

// For preview cards: a picture of this site is read here, not over the network.
export function ownPictures(service: Service, publicUrl: string | null, load: (url: string) => Promise<Buffer | null>): (url: string) => Promise<Buffer | null> {
  const prefix = publicUrl && `${publicUrl}/pictures/`
  return async (url) => (prefix && url.startsWith(prefix) ? service.pictures.publicJpeg(url.slice(prefix.length).replace(/\.jpg$/, '')) ?? null : load(url))
}
