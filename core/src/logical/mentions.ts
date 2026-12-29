import type { ReadTx, WriteTx } from './database.ts'
import { linkMentions, mentionedAddresses, shortenMentions, type Resolve } from '@rsc/render/src/mentions.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { mutualPeople, type PeerPerson } from './peers.ts'

// Names in posts (spec 2026-12-29-mentions, §1): `@paul` is stored as a link to a profile and
// shown as `@paul` again when the post is edited.

export interface NameScope {
  publicUrl: string | null
  now: string
  peers: boolean // false: only people here, for posts that never leave the site
  stored?: string // the text before an edit
}

// Everyone who can be named here: registered, and visible to all.
const MEMBERS = `FROM users u JOIN user a ON a.id = u.auth_user_id LEFT JOIN profiles p ON p.user_id = u.id
  WHERE u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')}`

const profileAddress = (site: string, handle: string): string => `${new URL(site).origin}/u/${handle}`

function peopleElsewhere(tx: ReadTx, scope: NameScope): PeerPerson[] {
  return scope.publicUrl && scope.peers ? mutualPeople(tx, scope.publicUrl, scope.now) : []
}

// Reads everything first: one hostile text can ask for thousands of names.
export function resolver(tx: ReadTx, scope: NameScope): Resolve {
  const { publicUrl } = scope
  if (!publicUrl) return () => null
  // An edit never changes whom a name means.
  const stored = mentionedAddresses(scope.stored ?? '')
  const here = new Set(tx.prepare(`SELECT u.handle ${MEMBERS}`).pluck().all() as string[])
  const elsewhere = new Map<string, string | null>() // null: two people of that name
  for (const { handle, origin } of peopleElsewhere(tx, scope)) {
    elsewhere.set(handle, elsewhere.has(handle) ? null : profileAddress(origin, handle))
  }
  return (handle) => stored.get(handle) ?? (here.has(handle) ? profileAddress(publicUrl, handle) : elsewhere.get(handle) ?? null)
}

// A mention never costs a post: what `work` wrote is undone, the rest of the transaction stays.
export function safely<T>(tx: WriteTx, what: string, fallback: T, work: () => T): T {
  try {
    return tx.transaction(work)()
  } catch (err) {
    // Some errors (disk full) end the whole transaction; going on would write outside of it.
    if (!tx.inTransaction) throw err
    console.error(`${what} failed:`, err instanceof Error ? err.message : err)
    return fallback
  }
}

export function linkNames(tx: WriteTx, content: string, scope: NameScope): string {
  return content.includes('@') ? safely(tx, 'linking names', content, () => linkMentions(content, resolver(tx, scope))) : content
}

// The author's own post, for the edit form and the list in it; undefined for anybody else's.
function ownPost(tx: ReadTx, postId: string, authorId: string): { content: string; localOnly: 0 | 1 } | undefined {
  return tx.prepare(`SELECT content, local_only AS localOnly FROM posts WHERE id = ? AND author_id = ? AND source = 'local'`)
    .get(postId, authorId) as { content: string; localOnly: 0 | 1 } | undefined
}

export function editableText(tx: ReadTx, input: { postId: string; authorId: string; publicUrl: string | null; now: string }): string | undefined {
  const post = ownPost(tx, input.postId, input.authorId)
  if (!post) return undefined
  const { content } = post
  return safely(tx, 'shortening names', content, () => shortenMentions(content, resolver(tx, { ...input, peers: !post.localOnly, stored: content })))
}

export interface NamedPerson { handle: string; displayName: string; avatar: string | null; site: string | null; insert: string }

const MAX_FOUND = 8

// Without accents: `elo` finds Élodie, `ip` finds İpek.
const plain = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

function startsAWord(text: string, q: string): boolean {
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true
  }
  return false
}

// The list in the composer. `postId`: the post being edited, undefined if it is not theirs.
export function findPeople(tx: ReadTx, input: { q: string; postId?: string; authorId: string; publicUrl: string | null; now: string }): NamedPerson[] | undefined {
  const post = input.postId === undefined ? undefined : ownPost(tx, input.postId, input.authorId)
  if (input.postId !== undefined && !post) return undefined
  const scope: NameScope = { publicUrl: input.publicUrl, now: input.now, peers: !post?.localOnly, stored: post?.content }
  const q = plain(input.q)
  if (!q) return []
  // ponytail: reads every member for each letter typed, and beyond 5,000 the last of the
  // alphabet are missing from the list (typing their name still works); an index then.
  const here = tx.prepare(`SELECT u.handle, u.display_name AS displayName, p.picture_version AS avatar ${MEMBERS} ORDER BY u.handle LIMIT 5000`)
    .all() as { handle: string; displayName: string; avatar: string | null }[]
  const pick = <P extends { handle: string; displayName: string }>(people: P[]): P[] => {
    const byHandle = people.filter((p) => p.handle.startsWith(q))
    // Handles first, so that people who only share the name do not push them off the list.
    return [...byHandle, ...people.filter((p) => !p.handle.startsWith(q) && startsAWord(plain(p.displayName), q))].slice(0, MAX_FOUND)
  }
  const found = [
    ...pick(here).map((p) => ({ ...p, origin: null })),
    ...pick(peopleElsewhere(tx, scope)),
  ].slice(0, MAX_FOUND)
  if (found.length === 0) return []
  const resolve = resolver(tx, scope)
  return found.map(({ handle, displayName, avatar, origin }) => {
    const site = origin ?? scope.publicUrl
    const address = site && profileAddress(site, handle)
    return {
      handle, displayName, avatar, site: origin && new URL(origin).host,
      insert: !address || resolve(handle) === address ? `@${handle} ` : `[@${handle}](${address}) `,
    }
  })
}
