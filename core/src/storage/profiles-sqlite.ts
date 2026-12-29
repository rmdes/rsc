import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { ProfileFields, PublicProfile } from '../domain/profile.ts'

// How long an unreachable page keeps its mark after the last success.
const KEEP_MARK_MS = 30 * 86_400_000
const EMPTY: ProfileFields = { bio: '', role: '', pronouns: '', place: '', links: [] }

// Profiles of local accounts and the state of their links. The rows go with the
// account by ON DELETE CASCADE; only retired_handles outlives it.
export class SqliteProfiles {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  get(userId: string): PublicProfile & { updatedAt: string | null } {
    const row = this.raw.prepare(
      `SELECT bio, role, pronouns, place, picture_version AS avatar, updated_at AS updatedAt FROM profiles WHERE user_id = ?`,
    ).get(userId) as Omit<ReturnType<SqliteProfiles['get']>, 'links'> | undefined
    const links = this.raw.prepare(
      `SELECT url, verified_at AS verifiedAt FROM profile_links WHERE user_id = ? ORDER BY position`,
    ).all(userId) as { url: string; verifiedAt: string | null }[]
    return { ...EMPTY, avatar: null, updatedAt: null, ...row, links: links.map((l) => ({ url: l.url, verified: l.verifiedAt !== null })) }
  }

  // picture: undefined keeps the present one, null removes it. `check` holds the links
  // that are new; a link that stays keeps its mark.
  save(userId: string, fields: ProfileFields, picture: Buffer | null | undefined, now: string): { check: string[] } {
    return this.raw.transaction(() => {
      this.raw.prepare(
        `INSERT INTO profiles (user_id, bio, role, pronouns, place, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET bio = excluded.bio, role = excluded.role, pronouns = excluded.pronouns,
           place = excluded.place, updated_at = excluded.updated_at`,
      ).run(userId, fields.bio, fields.role, fields.pronouns, fields.place, now)
      if (picture !== undefined) {
        const version = picture && createHash('sha256').update(picture).digest('hex').slice(0, 16)
        this.raw.prepare(`UPDATE profiles SET picture = ?, picture_version = ? WHERE user_id = ?`).run(picture, version, userId)
      }
      const had = this.raw.prepare(`SELECT url FROM profile_links WHERE user_id = ?`).pluck().all(userId) as string[]
      const drop = this.raw.prepare(`DELETE FROM profile_links WHERE user_id = ? AND url = ?`)
      for (const url of had) if (!fields.links.includes(url)) drop.run(userId, url)
      const put = this.raw.prepare(
        `INSERT INTO profile_links (user_id, position, url) VALUES (?, ?, ?) ON CONFLICT (user_id, url) DO UPDATE SET position = excluded.position`,
      )
      fields.links.forEach((url, i) => put.run(userId, i, url))
      return { check: fields.links.filter((url) => !had.includes(url)) }
    }).immediate()
  }

  // An admin's "Remove profile". The new updated_at also refuses an approval that was
  // looking at the old one.
  clear(userId: string, now: string): void {
    this.save(userId, EMPTY, null, now)
  }

  picture(userId: string): { jpeg: Buffer; version: string } | undefined {
    return this.raw.prepare(
      `SELECT picture AS jpeg, picture_version AS version FROM profiles WHERE user_id = ? AND picture IS NOT NULL`,
    ).get(userId) as { jpeg: Buffer; version: string } | undefined
  }

  avatarOf(userId: string): string | null {
    return (this.raw.prepare(`SELECT picture_version FROM profiles WHERE user_id = ?`).pluck().get(userId) as string | null | undefined) ?? null
  }

  handleOf(userId: string): string | undefined {
    return this.raw.prepare(`SELECT handle FROM users WHERE id = ?`).pluck().get(userId) as string | undefined
  }

  // The handle is retired now, not when it is given up: from here on a website links to
  // it, and assertHandleUnreserved keeps it for this account whatever happens next.
  markVerified(userId: string, url: string, now: string): void {
    this.raw.transaction(() => {
      const { changes } = this.raw.prepare(`UPDATE profile_links SET verified_at = ?, checked_at = ? WHERE user_id = ? AND url = ?`).run(now, now, userId, url)
      if (changes === 0) return // the link was taken off meanwhile
      this.raw.prepare(
        `INSERT INTO retired_handles (handle, user_id, retired_at) SELECT handle, id, ? FROM users WHERE id = ? ON CONFLICT DO NOTHING`,
      ).run(now, userId)
    }).immediate()
  }

  // definite: the page answered and does not link back, or is gone. Anything else keeps
  // the mark for 30 days since the last success.
  markFailed(userId: string, url: string, now: string, definite: boolean): void {
    const keepSince = new Date(Date.parse(now) - KEEP_MARK_MS).toISOString()
    this.raw.prepare(
      `UPDATE profile_links SET checked_at = ?, verified_at = CASE WHEN ? OR verified_at < ? THEN NULL ELSE verified_at END WHERE user_id = ? AND url = ?`,
    ).run(now, definite ? 1 : 0, keepSince, userId, url)
  }

  // Never checked first (NULL sorts lowest), then the longest unchecked.
  dueLinks(before: string, limit: number): { userId: string; url: string }[] {
    return this.raw.prepare(
      `SELECT user_id AS userId, url FROM profile_links WHERE checked_at IS NULL OR checked_at < ? ORDER BY checked_at, user_id, position LIMIT ?`,
    ).all(before, limit) as { userId: string; url: string }[]
  }
}
