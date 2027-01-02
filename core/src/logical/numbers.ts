// The numbers below a post, and on its page who it was: likes, reposts, quotes, bookmarks and mentions, from here, by feed and by
// webmention. Counted when asked, never stored. Each rule for what may be seen is the one its own list goes by.
import { handleThere } from '@rsc/render/src/handle-there.ts'
import { isFront, siteOf } from '../webmentions/rules.ts'
import { ALSO_THERE, HIDDEN_BY_ADMIN, ITS_PICTURE, STANDS_ELSEWHERE } from '../webmentions/seen-by-feed.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import type { Rsvp } from '../domain/event.ts'
import { aboutKey } from './acts.ts'
import { keptQuery, type ReadTx } from './database.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'
import { aboutOf, gist, permalinkOf } from './projector.ts'

type Counted = 'like' | 'repost'
export type RowKind = Counted | 'quote' | 'bookmark' | 'mention'
// from: where somebody is; null: a member here. handle: of a member or on a network. site: of whoever has a website. url: their page, or
// for a quote and a mention what they wrote.
export interface Somebody { name: string; from: 'web' | 'mastodon' | 'bluesky' | null; handle: string | null; site: string | null; url: string | null; picture: string | null }
export interface Row { kind: RowKind; count: number; people: Somebody[] }
// Of a line in For you. ids: of their acts here, by which the newest is known.
export type Told = Somebody & { ids?: string[] }
const MAX_NAMED = 100
export type Mine = Record<Counted | 'bookmark', string | null>
// written: those of `mine` that have words, which one press must not delete.
// post: the post here that the numbers are of, for what came back to it from other networks.
// answer: whether the reader goes, if it is an event.
export interface Numbers { likes: number; reposts: number; mine: Mine | null; answer: { id: string; is: Rsvp; words: boolean } | null; written: (keyof Mine)[]; post: string | null }

// Bookmarks too: who made them stands under the post, but how many is told nowhere at the button.
const HERE = `SELECT a.does, a.words, n.answer, p.id, ifnull(p.url, p.id) AS address, p.author_id AS authorId, u.handle, u.display_name AS name, (SELECT f.picture_version FROM profiles f WHERE f.user_id = u.id) AS avatar, (SELECT json_group_array(s.url) FROM site_addresses s WHERE s.post_id = p.id) AS onSite, ${personVisibleSql('u')} AS visible
  FROM item_acts a CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
  LEFT JOIN item_answers n ON n.logical_item_id = a.logical_item_id
  WHERE a.about_key = ? AND a.does IN ('like', 'repost', 'quote', 'bookmark', 'rsvp') ORDER BY p.published_at DESC, p.id`
const BY_FEED = `SELECT a.does, a.words, li.id, ifnull((SELECT k.key FROM logical_identity_keys_v2 k WHERE k.logical_item_id = li.id AND k.kind LIKE 'permalink%' LIMIT 1), li.id) AS address
  FROM item_acts a CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
  WHERE a.about_key = ? AND a.does IN ('like', 'repost', 'quote', 'bookmark') AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} ORDER BY li.timeline_sort_at DESC, li.id`
// A like that came by feed too is told by its address, so here it is not left out for that.
const BY_WEBMENTION = `SELECT w.kind AS does, w.id, w.page AS address, ifnull(nullif(w.author_name, ''), w.site) AS name, w.author_url AS authorUrl, w.site, ${ITS_PICTURE} FROM webmentions w
  WHERE w.post_id = ? AND w.state = 'shown' AND w.published_at <> '' AND (w.kind IN ('like', 'repost') AND NOT ${HIDDEN_BY_ADMIN} AND NOT ${ALSO_THERE} OR w.kind IN ('bookmark', 'mention') AND NOT ${STANDS_ELSEWHERE})
  ORDER BY w.published_at DESC, w.rowid`

// Without the posts that nobody can like: unknown, hidden, gone or without an address. A bare like,
// repost or bookmark has the numbers of what it is about. One like counts once, whatever ways it
// came: its own address tells.
export function numbersOf(tx: ReadTx, ids: string[], viewerId: string | null, publicUrl: string | null): Map<string, Numbers> {
  const found = new Map<string, Numbers>(), known = new Map<string, Numbers>()
  for (const id of ids) {
    const about = aboutOf(tx, id, publicUrl)
    if (!about) continue
    const key = aboutKey(about.url)
    let numbers = known.get(key)
    if (!numbers) known.set(key, numbers = count(tx, key, about.post, viewerId))
    found.set(id, numbers)
  }
  return found
}

interface Here { does: keyof Mine | 'rsvp' | 'quote'; words: number; answer: Rsvp | null; id: string; address: string; authorId: string; handle: string; name: string; avatar: string | null; onSite: string; visible: number }
interface ByFeed { does: Counted | 'quote' | 'bookmark'; words: number; id: string; address: string }
interface ByWebmention { does: RowKind; id: string; address: string; name: string; authorUrl: string; site: string; picture: string | null; network: 'mastodon' | 'bluesky' | null }
// ids: of all the ways it came.
type Found = ({ here: Here } | { feed: ByFeed } | { web: ByWebmention }) & { ids: string[] }

// What not to tell a member of: their own, by who wrote it and by the websites that are proven theirs, and what For you has as an entry already.
export interface Leave { id: string; sites: Set<string>; named: Set<string> }
export function leaving(tx: ReadTx, id: string): Leave {
  const links = keptQuery(tx, `SELECT url FROM profile_links WHERE user_id = ? AND verified_at IS NOT NULL`).all(id) as { url: string }[]
  const named = keptQuery(tx, `SELECT logical_item_id AS id FROM mentions WHERE user_id = ? AND gone = 0`).all(id) as { id: string }[]
  return { id, sites: new Set(links.map((l) => l.url).filter(isFront).map(siteOf)), named: new Set(named.map((n) => n.id)) }
}
const leftOut = (f: Found, { id, sites, named }: Leave): boolean => {
  if ('web' in f) return sites.has(f.web.site)
  const a = 'here' in f ? f.here : f.feed
  return a.words === 1 || a.does === 'quote' || named.has(a.id) || ('here' in f ? f.here.authorId === id : sites.has(siteOf(f.feed.address)))
}

// Everything that may be seen, by kind, each once.
function gather(tx: ReadTx, key: string, post: string | null): { rows: Here[]; seen: Record<RowKind, Map<string, Found>> } {
  const seen = { like: new Map(), repost: new Map(), quote: new Map(), bookmark: new Map(), mention: new Map() } as Record<RowKind, Map<string, Found>>
  // By its address on the author's own site: the address here.
  const same = new Map<string, string>(), rows = keptQuery(tx, HERE).all(key) as Here[]
  for (const a of rows) {
    if (!a.visible || a.does === 'rsvp') continue
    seen[a.does].set(aboutKey(a.address), { here: a, ids: [a.id] })
    for (const url of JSON.parse(a.onSite) as string[]) same.set(aboutKey(url), aboutKey(a.address))
  }
  const add = (does: RowKind, address: string, found: Found): void => {
    const at = same.get(aboutKey(address)) ?? aboutKey(address)
    seen[does].get(at)?.ids.push(...found.ids)
    // A webmention knows no quotes: one that came by feed too is here as a mention.
    if (!seen[does].has(at) && !(does === 'mention' && seen.quote.has(at))) seen[does].set(at, found)
  }
  for (const a of keptQuery(tx, BY_FEED).all(key) as ByFeed[]) add(a.does, a.address, { feed: a, ids: [a.id] })
  for (const a of post ? (keptQuery(tx, BY_WEBMENTION).all(post) as ByWebmention[]) : []) add(a.does, a.address, { web: a, ids: [a.id] })
  return { rows, seen }
}

function count(tx: ReadTx, key: string, post: string | null, viewerId: string | null): Numbers {
  const { rows, seen } = gather(tx, key, post), written: (keyof Mine)[] = []
  let answer: Numbers['answer'] = null
  const mine: Mine = { repost: null, like: null, bookmark: null }
  for (const a of rows) {
    if (a.authorId !== viewerId || a.does === 'quote') continue
    if (a.does === 'rsvp') answer = { id: a.id, is: a.answer!, words: a.words === 1 }
    else {
      mine[a.does] = a.id
      if (a.words) written.push(a.does)
    }
  }
  return { likes: seen.like.size, reposts: seen.repost.size, mine: viewerId === null ? null : mine, answer, written, post }
}

function somebody(tx: ReadTx, kind: RowKind, f: Found, publicUrl: string | null): Somebody | null {
  const said = kind === 'quote' || kind === 'mention'
  if ('here' in f) {
    const { id, name, handle, avatar } = f.here, page = `/u/${encodeURIComponent(handle)}`
    return { name, from: null, handle: `@${handle}`, site: null, url: said ? `/post/${id}` : page, picture: avatar && `${page}/avatar.jpg?v=${avatar}` }
  }
  if ('web' in f) {
    const { name, authorUrl, address, site, picture, network } = f.web
    return { name, from: network ?? 'web', handle: network && handleThere(authorUrl), site: network ? null : site, url: said ? address : authorUrl || address, picture }
  }
  const item = gist(tx, f.feed.id, publicUrl), by = item?.by
  if (!item || by?.kind !== 'remote_publisher') return null
  return { name: by.person?.name ?? by.displayName, from: 'web', handle: null, site: by.person?.site ?? (item.address ? siteOf(item.address) : null), url: said ? `/post/${f.feed.id}` : by.person?.profile ?? item.address, picture: by.person?.picture ?? by.logo }
}

// Who it was, members here first. What came back from other networks is added to it by whoever asks (api/rows-below.ts).
// only: one kind, for a line in For you, without `leave`. It names `most`, and one more if the newest, by its id, is further down.
export function rowsOf(tx: ReadTx, id: string, publicUrl: string | null, only?: { kind: RowKind; leave: Leave; most: number; newest: string }): (Row & { people: Told[] })[] {
  const about = aboutOf(tx, id, publicUrl), own = about && permalinkOf(tx, id)
  if (!about || !own || aboutKey(own) !== aboutKey(about.url)) return [] // a like without words has none of its own
  const { seen } = gather(tx, aboutKey(about.url), about.post)
  if (only) {
    // Left out only now: what came a second time, as a webmention, must go with the first.
    const all = [...seen[only.kind].values()].filter((f) => !leftOut(f, only.leave)), newest = all.slice(only.most).find((f) => f.ids.includes(only.newest))
    return all.length ? [{ kind: only.kind, count: all.length, people: [...all.slice(0, only.most), ...(newest ? [newest] : [])].flatMap((f) => { const p = somebody(tx, only.kind, f, publicUrl); return p ? [{ ...p, ids: f.ids }] : [] }) }] : []
  }
  return (Object.entries(seen) as [RowKind, Map<string, Found>][]).flatMap(([kind, all]) =>
    (all.size ? [{ kind, count: all.size, people: [...all.values()].slice(0, MAX_NAMED).flatMap((f) => somebody(tx, kind, f, publicUrl) ?? []) }] : []))
}
