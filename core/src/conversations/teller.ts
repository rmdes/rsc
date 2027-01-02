// Pushes the feed of an author when the shown answers to one of their posts have changed, as a new post does: else another site would learn of
// it only when it reads the feed again, which is half an hour. Looks at what was written since the last time, in whatever way it came.
import type Database from 'better-sqlite3'
import type { LocalPostEvent } from '../domain/bus.ts'
import { keptQuery } from '../logical/database.ts'
import type { Tell } from './told.ts'

const EVERY_MS = 5000
// A change can be saved a little after the time that stands in it.
const LATE_MS = 60_000

export function createTeller({ raw, told, push, now = () => new Date() }: { raw: Database.Database; told: Pick<Tell, 'more'>; push: (e: LocalPostEvent) => Promise<void>; now?: () => Date }) {
  const newest = (): number => (keptQuery(raw, `SELECT ifnull(max(rowid), 0) AS n FROM logical_items_v2`).get() as { n: number }).n
  // What was said last of a post. Lost at a restart: then one push too many.
  const said = new Map<string, string | undefined>()
  let since = now().toISOString(), item = newest(), timer: NodeJS.Timeout | undefined

  // One push for each author, however many of their posts it is about. Never rejects.
  async function look(): Promise<number> {
    try {
      const from = new Date(Date.parse(since) - LATE_MS).toISOString(), after = item
      since = now().toISOString()
      item = newest()
      const posts = keptQuery(raw,
        `SELECT p.id, p.author_id AS authorId, u.handle FROM posts p JOIN users u ON u.id = p.author_id WHERE p.source = 'local' AND p.local_only = 0 AND p.url IS NOT NULL AND p.id IN (
           SELECT post_id FROM webmentions WHERE changed_at >= @from AND kind = 'reply'
           UNION SELECT post_id FROM network_answers WHERE changed_at >= @from AND kind = 'answer'
           UNION SELECT parent_logical_item_id FROM logical_items_v2 WHERE rowid > @after AND origin = 'remote' AND parent_state = 'resolved')`,
      ).all({ from, after }) as { id: string; authorId: string; handle: string }[]
      if (!posts.length) return 0
      const more = told.more(posts.map((p) => p.id)), authors = new Map<string, string>()
      for (const p of posts) {
        const version = more.get(p.id)?.version
        if (said.has(p.id) && said.get(p.id) === version) continue
        said.set(p.id, version)
        authors.set(p.authorId, p.handle)
      }
      for (const [authorId, handle] of authors) await push({ authorId, handle })
      return authors.size
    } catch (err) {
      console.error('telling of new answers failed:', err instanceof Error ? err.message : err)
      return 0
    }
  }

  return {
    look,
    start(): void {
      const next = (): void => { timer = setTimeout(() => void look().then(() => timer && next()), EVERY_MS) }
      next()
    },
    stop(): void {
      clearTimeout(timer)
      timer = undefined
    },
  }
}
