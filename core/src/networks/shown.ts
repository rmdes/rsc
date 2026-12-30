// The one rule for what came back from other networks and may be seen (spec
// 2026-12-30-other-networks §7). Conditions for SQL, apart from store.ts, which the projector
// would else load with all of the networks' code.
import { personVisibleSql } from '../storage/person-visible.ts'

// A registered member others may see.
export const member = (id: string): string =>
  `EXISTS (SELECT 1 FROM users u JOIN user a ON a.id = u.auth_user_id WHERE u.id = ${id} AND u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')})`

export const takesAnswers = (memberId: string): string =>
  `${member(memberId)} AND NOT EXISTS (SELECT 1 FROM network_modes WHERE member_id = ${memberId} AND mode = 'off')`

// `alias`: a row of network_answers. owner: the author of its post.
export const shownSql = (alias: string, owner: string): string =>
  `${alias}.state = 'shown' AND ${alias}.by_admin = 0 AND ${takesAnswers(owner)}`
