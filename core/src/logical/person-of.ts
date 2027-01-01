// Whether a remote post is from a person or from a feed.
import { parseable, pageKey, sameHost, samePage } from '../domain/same-page.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { keptQuery, type ReadTx } from './database.ts'
import { approvedInstanceFor } from './membership.ts'
import { peopleOf } from './peers.ts'
import type { SelectedAuthor } from './types.ts'

type Remote = Extract<SelectedAuthor, { kind: 'remote_publisher' }>
export interface Publisher { canonical_feed_url: string | null; identity_level: string }

const picture = (profile: string, version: string | null): string | null => version && `${profile}/avatar.jpg?v=${version}`

// `named`: the feed that the post itself names as its author's (<source url> in RSS). `name`: the
// name the feed gives.
export function whoIs(tx: ReadTx, publisher: Publisher | undefined, named: string | null, name: string): Pick<Remote, 'person' | 'logo'> {
  const feed = publisher?.canonical_feed_url
  if (!parseable(feed) || !URL.canParse(feed)) return { person: null, logo: null }
  const other = named !== null && !(parseable(named) && samePage(named, feed))
  // The feed of all of a site names the author's own feed. Only for its own people.
  const person = memberThere(tx, feed, name) ?? (other
    ? (parseable(named) && sameHost(named, feed) ? memberThere(tx, named, name) : null)
    : publisher?.identity_level === 'feed_anchored' ? provenMember(tx, feed) : null)
  // A stranger's feed can name any author: that one's logo would make it look real.
  return { person, logo: person || other ? null : aboutOf(tx, feed)?.logo ?? null }
}

// A member of a connected site, by the address of their feed.
function memberThere(tx: ReadTx, feed: string, name: string): Remote['person'] {
  const { origin, host, pathname } = new URL(feed)
  const handle = /^\/(?:users\/([^/]+)\/|u\/([^/]+)\/feed\.xml$)/.exec(pathname)?.slice(1).find(Boolean)
  if (!handle || approvedInstanceFor(tx, feed)?.governance !== 'allowed') return null
  const people = peopleOf(tx, origin, new Date().toISOString())
  // Other software has feeds at such addresses too, but perhaps no /u/ pages.
  if (!people) return { name, handle, site: host, picture: null, profile: origin }
  const known = people.byHandle.get(handle)
  const profile = `${origin}/u/${handle}`
  return { name: known?.displayName ?? name, handle, site: host, picture: picture(profile, known?.avatar ?? null), profile }
}

// Whether following this feed is following a person of a connected site.
export const isPersonsFeed = (tx: ReadTx, feed: string): boolean => parseable(feed) && URL.canParse(feed) && memberThere(tx, feed, '') !== null

// The member who has proven that the feed's site is theirs. Its front page carries the mark, as in
// ownSites (webmentions/store.ts): a verified github.com/ann says nothing about github.com.
function provenMember(tx: ReadTx, feed: string): Remote['person'] {
  const site = pageKey(new URL(feed).origin)!
  const members = keptQuery(tx,
    `SELECT DISTINCT u.handle, u.display_name AS name, p.picture_version AS avatar
     FROM profile_links l JOIN users u ON u.id = l.user_id JOIN user a ON a.id = u.auth_user_id LEFT JOIN profiles p ON p.user_id = u.id
     WHERE l.verified_at IS NOT NULL AND l.url IN (?, ?, ?, ?) AND u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')} LIMIT 2`,
  ).all(...['https://', 'https://www.', 'http://', 'http://www.'].map((start) => `${start}${site}/`)) as { handle: string; name: string; avatar: string | null }[]
  if (members.length !== 1 || aboutOf(tx, feed)?.severalAuthors) return null
  const [{ handle, name, avatar }] = members
  return { name, handle: null, site, picture: picture(`/u/${handle}`, avatar), profile: `/u/${handle}` }
}

// What the feed said of itself when it was last read.
const aboutOf = (tx: ReadTx, feed: string) =>
  keptQuery(tx, `SELECT a.logo, a.several_authors AS severalAuthors FROM remote_sources_v2 s JOIN source_about a ON a.source_id = s.id WHERE s.canonical_url = ?`)
    .get(feed) as { logo: string | null; severalAuthors: 0 | 1 } | undefined
