import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { ProfileFields, PublicProfile } from '../domain/profile.ts'
import { personVisibleSql } from './person-visible.ts'

// How long an unreachable page keeps its mark after the last success.
const KEEP_MARK_MS = 30 * 86_400_000
const keepSince = (now: string): string => new Date(Date.parse(now) - KEEP_MARK_MS).toISOString()
export const jpegUri = (jpeg: Buffer): string => `data:image/jpeg;base64,${jpeg.toString('base64')}`

// For the admin, who may look at people nobody else can see yet: hence the picture inline.
export interface ReviewProfile extends ProfileFields { picture: string | null; updatedAt: string | null }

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
  // without a mark, new ones first: people save again once their page links back. A link
  // that stays keeps its mark.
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
      const before = this.raw.prepare(`SELECT url, verified_at IS NOT NULL AS verified FROM profile_links WHERE user_id = ?`).all(userId) as { url: string; verified: number }[]
      const had = before.map((l) => l.url)
      const drop = this.raw.prepare(`DELETE FROM profile_links WHERE user_id = ? AND url = ?`)
      for (const url of had) if (!fields.links.includes(url)) drop.run(userId, url)
      const put = this.raw.prepare(
        `INSERT INTO profile_links (user_id, position, url) VALUES (?, ?, ?) ON CONFLICT (user_id, url) DO UPDATE SET position = excluded.position`,
      )
      fields.links.forEach((url, i) => put.run(userId, i, url))
      const unmarked = fields.links.filter((url) => before.some((l) => l.url === url && !l.verified))
      return { check: [...fields.links.filter((url) => !had.includes(url)), ...unmarked] }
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

  pictureUri(userId: string): string | null {
    const picture = this.picture(userId)
    return picture ? jpegUri(picture.jpeg) : null
  }

  forReview(userId: string): ReviewProfile {
    const { avatar: _, links, ...rest } = this.get(userId)
    return { ...rest, links: links.map((l) => l.url), picture: this.pictureUri(userId) }
  }

  handleOf(userId: string): string | undefined {
    return this.raw.prepare(`SELECT handle FROM users WHERE id = ?`).pluck().get(userId) as string | undefined
  }

  // The handle is retired now, not when it is given up: from here on a website links to
  // it, and assertHandleUnreserved keeps it for this account whatever happens next.
  // No mark under a handle retired for someone else: the website means them. That is
  // whoever took the handle before a check of its former owner ended (see retire).
  markVerified(userId: string, url: string, now: string): void {
    this.raw.transaction(() => {
      const { changes } = this.raw.prepare(
        `UPDATE profile_links SET checked_at = ?, verified_at = CASE WHEN EXISTS (
           SELECT 1 FROM users u JOIN retired_handles r ON r.handle = u.handle WHERE u.id = profile_links.user_id AND r.user_id <> u.id
         ) THEN NULL ELSE ? END WHERE user_id = ? AND url = ?`,
      ).run(now, now, userId, url)
      if (changes === 0) return // the link was taken off meanwhile
      this.retire(this.handleOf(userId)!, userId, now)
    }).immediate()
  }

  // A website links to this handle: from now on it is only for this account, which may
  // have given it up while the page was being read.
  retire(handle: string, userId: string, now: string): void {
    this.raw.prepare(`INSERT INTO retired_handles (handle, user_id, retired_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(handle, userId, now)
  }

  // definite: the page answered and does not link back, or is gone. Anything else keeps
  // the mark for 30 days since the last success.
  markFailed(userId: string, url: string, now: string, definite: boolean): void {
    this.raw.prepare(
      `UPDATE profile_links SET checked_at = ?, verified_at = CASE WHEN ? OR verified_at < ? THEN NULL ELSE verified_at END WHERE user_id = ? AND url = ?`,
    ).run(now, definite ? 1 : 0, keepSince(now), userId, url)
  }

  // The 30 days end whether or not there was room to check again.
  expireMarks(now: string): void {
    this.raw.prepare(`UPDATE profile_links SET verified_at = NULL WHERE verified_at < ?`).run(keepSince(now))
  }

  // What a check starts from. Undefined: the link was taken off, or its owner is gone or
  // waits for approval, so nobody else can see the profile.
  linkToCheck(userId: string, url: string): { handle: string; checkedAt: string | null } | undefined {
    return this.raw.prepare(
      `SELECT u.handle, l.checked_at AS checkedAt FROM profile_links l JOIN users u ON u.id = l.user_id
       WHERE l.user_id = ? AND l.url = ? AND ${personVisibleSql('u')}`,
    ).get(userId, url) as { handle: string; checkedAt: string | null } | undefined
  }

  // Never checked first (NULL sorts lowest), then the longest unchecked.
  dueLinks(before: string, limit: number): { userId: string; url: string }[] {
    return this.raw.prepare(
      `SELECT l.user_id AS userId, l.url FROM profile_links l JOIN users u ON u.id = l.user_id
       WHERE (l.checked_at IS NULL OR l.checked_at < ?) AND ${personVisibleSql('u')} ORDER BY l.checked_at, l.user_id, l.position LIMIT ?`,
    ).all(before, limit) as { userId: string; url: string }[]
  }
}
