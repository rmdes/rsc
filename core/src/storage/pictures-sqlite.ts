import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { DomainError } from '../domain/types.ts'
import { personVisibleSql } from './person-visible.ts'

type Db = Database.Database

// Pictures in posts (spec 2026-12-30-post-pictures). One row for each: uploaded first, then
// taken by a post or by a post that waits for approval, and deleted with it (ON DELETE CASCADE).
// ponytail: JPEGs of about 300 KB in the database, so a picture and its post are one transaction
// and one backup. Files under /app/data if a site ever keeps tens of gigabytes.
export const PICTURE_LIMITS = {
  perPost: { key: 'pictures_per_post', default: 4, min: 0, max: 10 }, // 0: no pictures
  maxMb: { key: 'picture_max_mb', default: 10, min: 1, max: 10 }, // the whole upload is held in memory
  spaceMb: { key: 'picture_space_mb', default: 200, min: 1, max: 100_000 },
} as const
export type PictureLimits = Record<keyof typeof PICTURE_LIMITS, number>
export const inRange = (name: keyof typeof PICTURE_LIMITS, v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= PICTURE_LIMITS[name].min && (v as number) <= PICTURE_LIMITS[name].max
export async function readPictureLimits(get: (key: string) => Promise<string | undefined>): Promise<PictureLimits> {
  const read = async (name: keyof typeof PICTURE_LIMITS) => {
    const n = Number((await get(PICTURE_LIMITS[name].key)) ?? NaN)
    return inRange(name, n) ? n : PICTURE_LIMITS[name].default
  }
  return { perPost: await read('perPost'), maxMb: await read('maxMb'), spaceMb: await read('spaceMb') }
}

const MAX_ALT = 1000
export interface PictureRef { id: string; alt: string }
// The list a request sends, in order. Null: not usable.
export function pictureRefs(v: unknown, max: number): PictureRef[] | null {
  if (!Array.isArray(v) || v.length > max) return null
  const refs = v.map((p: { id?: unknown; alt?: unknown } | null) => ({ id: p?.id, alt: typeof p?.alt === 'string' ? p.alt.replace(/\s+/g, ' ').trim() : p?.alt }))
  const ok = refs.every((r) => typeof r.id === 'string' && typeof r.alt === 'string' && r.alt.length <= MAX_ALT)
  return ok && new Set(refs.map((r) => r.id)).size === refs.length ? (refs as PictureRef[]) : null
}

type Owner = { post: string } | { held: string }
// Makes these the pictures of a post, in this order; the ones it had and that are not in the
// list are deleted. Inside the caller's transaction, which a refusal undoes. True: something changed.
export function setPictures(tx: Db, authorId: string, owner: Owner, refs: PictureRef[]): boolean {
  const [column, id] = 'post' in owner ? ['post_id', owner.post] : ['held_id', owner.held]
  const had = tx.prepare(`SELECT id, alt FROM post_pictures WHERE ${column} = ? ORDER BY position`).all(id) as PictureRef[]
  if (JSON.stringify(had) === JSON.stringify(refs)) return false
  tx.prepare(`DELETE FROM post_pictures WHERE ${column} = ? AND id NOT IN (SELECT value FROM json_each(?))`).run(id, JSON.stringify(refs.map((r) => r.id)))
  const take = tx.prepare(
    `UPDATE post_pictures SET ${column} = @owner, position = @position, alt = @alt
     WHERE id = @id AND author_id = @authorId AND (${column} = @owner OR (post_id IS NULL AND held_id IS NULL))`,
  )
  refs.forEach((r, position) => {
    if (take.run({ owner: id, position, alt: r.alt, id: r.id, authorId }).changes === 0) throw new DomainError('a picture is no longer there; add it again')
  })
  return true
}

export interface PostPicture { id: string; alt: string; size: number }
export const picturesOf = (tx: Db, postId: string): PostPicture[] =>
  tx.prepare(`SELECT id, alt, size FROM post_pictures WHERE post_id = ? ORDER BY position`).all(postId) as PostPicture[]

export class SqlitePictures {
  private raw: Db

  constructor(raw: Db) {
    this.raw = raw
  }

  usedBytes(authorId: string): number {
    return this.raw.prepare(`SELECT coalesce(sum(size), 0) FROM post_pictures WHERE author_id = ?`).pluck().get(authorId) as number
  }

  // Null: no room. Counted again here, as several uploads may have been drawn meanwhile.
  add(authorId: string, jpeg: Buffer, spaceBytes: number, now: string): string | null {
    return this.raw.transaction(() => {
      if (this.usedBytes(authorId) + jpeg.length > spaceBytes) return null
      const id = randomUUID()
      this.raw.prepare(`INSERT INTO post_pictures (id, author_id, size, created_at, jpeg) VALUES (?, ?, ?, ?, ?)`).run(id, authorId, jpeg.length, now, jpeg)
      return id
    }).immediate()
  }

  // Only what everybody may see: in a published post of a visible person.
  publicJpeg(id: string): Buffer | undefined {
    return this.raw.prepare(
      `SELECT m.jpeg FROM post_pictures m JOIN posts p ON p.id = m.post_id JOIN users u ON u.id = p.author_id WHERE m.id = ? AND ${personVisibleSql('u')}`,
    ).pluck().get(id) as Buffer | undefined
  }

  // Those of these that are uploads of theirs, and that no other post has than this one.
  ownOf(ids: string[], authorId: string, postId: string | null): string[] {
    return this.raw.prepare(`SELECT id FROM post_pictures WHERE id IN (SELECT value FROM json_each(?)) AND author_id = ? AND held_id IS NULL AND (post_id IS NULL OR post_id = ?)`).pluck().all(JSON.stringify(ids), authorId, postId) as string[]
  }

  // The newest of a member's own, for an app that shows them. Only those everybody may see.
  ownPublic(authorId: string, limit: number): { id: string; createdAt: string }[] {
    return this.raw.prepare(`SELECT id, created_at AS createdAt FROM post_pictures WHERE author_id = ? AND post_id IS NOT NULL ORDER BY created_at DESC, id LIMIT ?`).all(authorId, limit) as { id: string; createdAt: string }[]
  }

  ofPost(postId: string): PictureRef[] {
    return this.raw.prepare(`SELECT id, alt FROM post_pictures WHERE post_id = ? ORDER BY position`).all(postId) as PictureRef[]
  }

  ofHeld(heldId: string): PictureRef[] {
    return this.raw.prepare(`SELECT id, alt FROM post_pictures WHERE held_id = ? ORDER BY position`).all(heldId) as PictureRef[]
  }

  // Of a waiting post: for its author, or for an admin (null).
  heldJpeg(id: string, authorId: string | null): Buffer | undefined {
    return this.raw.prepare(`SELECT jpeg FROM post_pictures WHERE id = @id AND held_id IS NOT NULL AND (@authorId IS NULL OR author_id = @authorId)`).pluck().get({ id, authorId }) as Buffer | undefined
  }

  count(postId: string): number {
    return this.raw.prepare(`SELECT count(*) FROM post_pictures WHERE post_id = ?`).pluck().get(postId) as number
  }

  // Uploads that no post used.
  sweep(now: string): number {
    const before = new Date(Date.parse(now) - 86_400_000).toISOString()
    return this.raw.prepare(`DELETE FROM post_pictures WHERE post_id IS NULL AND held_id IS NULL AND created_at < ?`).run(before).changes
  }
}
