import type { Database } from 'better-sqlite3'

// The number a browser gives a post before it sends it (spec 2027-01-01-offline §4).
type Db = Pick<Database, 'prepare'>
export const isNumber = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)

// In the transaction that saves the post. A second one with the same number throws, and nothing of it is saved.
export function keepNumber(tx: Db, authorId: string, key: string | undefined, postId: string | null, now: string): void {
  if (key) tx.prepare('INSERT INTO posted_once (author_id, key, post_id, at) VALUES (?, ?, ?, ?)').run(authorId, key, postId, now)
}
export const byNumber = (db: Db, authorId: string, key: string) =>
  db.prepare('SELECT post_id AS id FROM posted_once WHERE author_id = ? AND key = ?').get(authorId, key) as { id: string | null } | undefined
// What the second of two at the same moment runs into.
export const isTaken = (err: unknown) => (err as { code?: string }).code === 'SQLITE_CONSTRAINT_PRIMARYKEY' && String((err as Error).message).includes('posted_once')
