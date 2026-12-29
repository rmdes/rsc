import { drawCard, type CardContent } from './draw.ts'

// Anyone can ask for a card, so photo fetches and drawing are bounded: a few at a time, a
// short queue, and finished cards kept in memory by content (an edit is a new card; an old
// one ages out). The text is prepared before the queue, as for a page view.
const MAX_KEPT = 200
export const MAX_ACTIVE = 4 // photo fetch and drawing together
const MAX_WAITING = 20
const RETRY_PHOTO_MS = 10 * 60_000

export interface Card { jpeg: Buffer; complete: boolean } // complete: false = its photo failed
export interface Cards { get(spec: CardContent & { photoUrl: string | null }): Promise<Card | 'busy'> }

export function createCards({ draw = drawCard, loadPhoto, now = Date.now }: {
  draw?: (content: CardContent, photo: Buffer | null) => Promise<Buffer>
  loadPhoto: (url: string) => Promise<Buffer | null>
  now?: () => number
}): Cards {
  const kept = new Map<string, Card & { at: number }>()
  const running = new Map<string, Promise<Card>>()
  const waiting: (() => void)[] = []
  let active = 0

  async function make(key: string, { photoUrl, ...content }: CardContent & { photoUrl: string | null }): Promise<Card> {
    if (active >= MAX_ACTIVE) await new Promise<void>((resume) => waiting.push(resume)) // inherits the place
    else active++
    try {
      const photo = photoUrl ? await loadPhoto(photoUrl) : null
      const card = { jpeg: await draw(content, photo), complete: !photoUrl || photo !== null }
      kept.delete(key)
      kept.set(key, { ...card, at: now() })
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string)
      return card
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }

  return {
    async get(spec) {
      const key = JSON.stringify([spec.name, spec.body, spec.site, spec.photoUrl])
      const hit = kept.get(key)
      if (hit && (hit.complete || now() - hit.at < RETRY_PHOTO_MS)) return hit
      const same = running.get(key)
      if (same) return same
      // A kept card that is only due for a photo retry is better than none.
      if (active >= MAX_ACTIVE && waiting.length >= MAX_WAITING) return hit ?? 'busy'
      const work = make(key, spec).finally(() => running.delete(key))
      running.set(key, work)
      return work
    },
  }
}
