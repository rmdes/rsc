// The one rule for what came back from other networks and may be seen (spec
// 2026-12-30-other-networks §7). Conditions for SQL, apart from store.ts, which the projector
// would else load with all of the networks' code.
import type Database from 'better-sqlite3'
import { personVisibleSql } from '../storage/person-visible.ts'

// A registered member others may see.
export const member = (id: string): string =>
  `EXISTS (SELECT 1 FROM users u JOIN user a ON a.id = u.auth_user_id WHERE u.id = ${id} AND u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')})`

export const takesAnswers = (memberId: string): string =>
  `${member(memberId)} AND NOT EXISTS (SELECT 1 FROM network_modes WHERE member_id = ${memberId} AND mode = 'off')`

// `alias`: a row of network_answers. owner: the author of its post.
export const shownSql = (alias: string, owner: string): string =>
  `${alias}.state = 'shown' AND ${alias}.by_admin = 0 AND ${takesAnswers(owner)}`

// Notes that this post replies to that answer, if it is a reply to the answer's post.
export function noteAnswer(raw: Database.Database, postId: string, key: string): void {
  raw.prepare(
    `INSERT INTO network_replies (post_id, answer) SELECT r.id, a.id FROM network_answers a JOIN posts p ON p.id = a.post_id JOIN posts r ON r.in_reply_to_post_id = p.id
     WHERE r.id = ? AND a.id = ? AND a.kind = 'answer' AND ${shownSql('a', 'p.author_id')}`,
  ).run(postId, key)
}
