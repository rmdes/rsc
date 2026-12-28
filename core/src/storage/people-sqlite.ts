import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { personVisibleSql } from './person-visible.ts'

export const MAX_HELD = 10

export interface HeldPost { id: string; content: string; inReplyToId: string | null; createdAt: string }

// People and their standing: approval, posts waiting for it, review, bans.
export class SqlitePeople {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  // One transaction for work that spans stores; nested writes become savepoints.
  write<T>(fn: () => T): T {
    return this.raw.transaction(fn).immediate()
  }

  isVisible(userId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${personVisibleSql('u')}`).get(userId) !== undefined
  }

  // Keyed by login: a signed-in account may have no `users` row yet, which waits too.
  isWaitingAuthUser(authUserId: string): boolean {
    const off = this.raw.prepare(`SELECT 1 FROM instance_settings WHERE key = 'approval' AND value = 'off'`).get()
    if (off) return false
    return this.raw.prepare(`SELECT 1 FROM users WHERE auth_user_id = ? AND approved_at IS NOT NULL`).get(authUserId) === undefined
  }

  stampApproved(userId: string, now: string): void {
    // Read first: sessionAuth calls this on every admin request.
    if (!this.raw.prepare(`SELECT 1 FROM users WHERE id = ? AND approved_at IS NULL`).get(userId)) return
    this.raw.prepare(`UPDATE users SET approved_at = ? WHERE id = ? AND approved_at IS NULL`).run(now, userId)
  }

  hold(input: { authorId: string; content: string; replyToId: string | null; now: string }): 'held' | 'full' {
    return this.write(() => {
      const n = this.raw.prepare(`SELECT count(*) FROM held_posts WHERE author_id = ?`).pluck().get(input.authorId) as number
      if (n >= MAX_HELD) return 'full'
      this.raw.prepare(`INSERT INTO held_posts (id, author_id, content, in_reply_to_id, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(randomUUID(), input.authorId, input.content, input.replyToId, input.now)
      return 'held'
    })
  }

  // rowid breaks ties: two posts can share a millisecond.
  listHeld(authorId: string): HeldPost[] {
    return this.raw.prepare(
      `SELECT id, content, in_reply_to_id AS inReplyToId, created_at AS createdAt FROM held_posts WHERE author_id = ? ORDER BY created_at, rowid`,
    ).all(authorId) as HeldPost[]
  }

  deleteHeld(authorId: string, id: string): boolean {
    return this.raw.prepare(`DELETE FROM held_posts WHERE id = ? AND author_id = ?`).run(id, authorId).changes > 0
  }
}
