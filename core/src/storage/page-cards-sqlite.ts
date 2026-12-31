import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type { PageCardDto } from '../logical/types.ts'
import { readEvent, type EventDto } from '../domain/event.ts'
import { siteOf } from '../webmentions/rules.ts'

export interface NewCard { asked: string; url: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: Buffer | null; picture: Buffer | null; event?: EventDto | null }
export type ReplyPage = { url: string; cardId: string | null }

const DAY_MS = 86_400_000
const dayBefore = (now: string): string => new Date(Date.parse(now) - DAY_MS).toISOString()

export function cardDto(raw: Database.Database, id: string): PageCardDto | null {
  const r = raw.prepare(
    `SELECT url, title, summary, author_name AS name, author_url AS authorUrl, has_author_photo AS photo, has_picture AS picture, (SELECT event FROM page_card_events WHERE card_id = page_cards.id) AS event FROM page_cards WHERE id = ?`,
  ).get(id) as { url: string; title: string | null; summary: string | null; name: string | null; authorUrl: string | null; photo: number; picture: number; event: string | null } | undefined
  if (!r) return null
  return {
    id, url: r.url, site: siteOf(r.url), title: r.title, summary: r.summary,
    author: r.name || r.authorUrl ? { name: r.name, url: r.authorUrl } : null,
    authorPhoto: r.photo === 1, picture: r.picture === 1, event: readEvent(r.event),
  }
}

// What RSC read of pages that members answer. A card never changes; reading again makes another.
export class SqlitePageCards {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  add(userId: string, c: NewCard, now: string): PageCardDto {
    const id = randomUUID()
    this.raw.prepare(
      `INSERT INTO page_cards (id, read_by, asked, url, title, summary, author_name, author_url, read_at, has_author_photo, has_picture, author_photo, picture)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, c.asked, c.url, c.title, c.summary, c.author?.name ?? null, c.author?.url ?? null, now, c.authorPhoto ? 1 : 0, c.picture ? 1 : 0, c.authorPhoto, c.picture)
    if (c.event) this.raw.prepare(`INSERT INTO page_card_events (card_id, event) VALUES (?, ?)`).run(id, JSON.stringify(c.event))
    return cardDto(this.raw, id)!
  }

  recent(userId: string, asked: string, now: string): PageCardDto | undefined {
    const id = this.raw.prepare(`SELECT id FROM page_cards WHERE read_by = ? AND asked = ? AND read_at > ? ORDER BY read_at DESC LIMIT 1`)
      .pluck().get(userId, asked, dayBefore(now)) as string | undefined
    return id === undefined ? undefined : cardDto(this.raw, id) ?? undefined
  }

  // Only whoever had it read may publish with it.
  ofReader(id: string, userId: string): { url: string } | undefined {
    return this.raw.prepare(`SELECT url FROM page_cards WHERE id = ? AND read_by = ?`).get(id, userId) as { url: string } | undefined
  }

  pictures(id: string): { author: Buffer | null; picture: Buffer | null } | undefined {
    return this.raw.prepare(`SELECT author_photo AS author, picture FROM page_cards WHERE id = ?`).get(id) as { author: Buffer | null; picture: Buffer | null } | undefined
  }

  posts(id: string): string[] {
    return this.raw.prepare(`SELECT post_id FROM post_page_cards WHERE card_id = ?`).pluck().all(id) as string[]
  }

  sweep(now: string): number {
    return this.raw.prepare(
      `DELETE FROM page_cards WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM post_page_cards p WHERE p.card_id = page_cards.id)
         AND NOT EXISTS (SELECT 1 FROM held_page_replies h WHERE h.card_id = page_cards.id)`,
    ).run(dayBefore(now)).changes
  }
}
