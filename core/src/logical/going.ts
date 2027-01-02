// Who goes to an event: answers of members, of people whose feeds RSC reads, and by webmention. Read when asked,
// never stored. Each rule for what may be seen is the one numbers.ts goes by.
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { Rsvp } from '../domain/event.ts'
import { short } from '../domain/profile.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { authorKey, isFront, siteOf } from '../webmentions/rules.ts'
import { HIDDEN_BY_ADMIN, ITS_PICTURE } from '../webmentions/seen-by-feed.ts'
import { aboutKey } from './acts.ts'
import type { ReadTx } from './database.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'
import type { Leave } from './numbers.ts'
import { aboutOf, projectItem } from './projector.ts'

// url: a member's page, or the answer on its own site. words: of the post `id`, which is here.
export interface Goer { answer: Rsvp; name: string; site: string | null; url: string; picture: string | null; member: { handle: string; avatar: string | null } | null; words: { id: string; text: string } | null; ids?: string[] } // ids: only for a line in For you, as Told in numbers.ts
// keys: what makes two answers those of one person, or one answer. out: not to be told to whom `leave` is of.
interface Said extends Goer { ids: string[]; at: string; keys: string[]; out: boolean }

const HERE = `SELECT p.id, p.author_id AS authorId, ifnull(p.url, p.id) AS address, p.content, a.words, n.answer, ifnull(p.edited_at, p.published_at) AS at, u.handle, u.display_name AS name, f.picture_version AS avatar,
    (SELECT json_group_array(s.url) FROM site_addresses s WHERE s.post_id = p.id) AS onSite,
    (SELECT json_group_array(l.url) FROM profile_links l WHERE l.user_id = u.id AND l.verified_at IS NOT NULL) AS links
  FROM item_acts a JOIN item_answers n ON n.logical_item_id = a.logical_item_id JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local'
    JOIN users u ON u.id = p.author_id LEFT JOIN profiles f ON f.user_id = u.id
  WHERE a.about_key = ? AND a.does = 'rsvp' AND ${personVisibleSql('u')}`
const BY_FEED = `SELECT li.id FROM item_acts a CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
  WHERE a.about_key = ? AND a.does = 'rsvp' AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
  ORDER BY li.timeline_sort_at DESC LIMIT 200` // each is read whole, on every visit; as many as replies (webmentions/store.ts)
const BY_WEBMENTION = `SELECT w.id, w.page, w.site, w.author_name AS name, w.author_url AS authorUrl, w.content <> '' AS words, n.answer, n.said_at AS at, ${ITS_PICTURE} FROM webmentions w JOIN webmention_answers n ON n.webmention_id = w.id
  WHERE w.post_id = ? AND w.kind = 'reply' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`

const wordsOf = (id: string, content: string | null, source: 'local' | 'remote'): Goer['words'] => {
  const text = short(plaintext(renderPostHtml({ content: (content ?? '').slice(0, 5000), source })), 300)
  return text === null ? null : { id, text }
}
// A page can say that anybody wrote it. Only for its own site is that a proof that two answers are one person's.
// The same name on the same site is the same person to whoever reads the list.
const personKeys = (name: string, url: string | null, site: string): string[] => [`${site} ${name}`, ...(url && siteOf(url) === site ? [authorKey(url)] : [])]

// First come first. Of one person the latest answer. left: a member who is told of it: without their own answers and what For you has
// as an entry already.
export function goersOf(tx: ReadTx, id: string, publicUrl: string | null, left: Leave | null = null): Goer[] {
  const about = aboutOf(tx, id, publicUrl)
  if (!about) return []
  const key = aboutKey(about.url), said: Said[] = []
  const onSites = new Set<string>()
  for (const p of tx.prepare(HERE).all(key) as { id: string; authorId: string; address: string; content: string; words: number; answer: Rsvp; at: string; handle: string; name: string; avatar: string | null; onSite: string; links: string }[]) {
    // The same post on its author's own site: what stands here counts.
    for (const url of JSON.parse(p.onSite) as string[]) onSites.add(aboutKey(url))
    const url = `/u/${p.handle}`
    said.push({
      ids: [p.id], answer: p.answer, name: p.name, site: null, url, picture: null, member: { handle: p.handle, avatar: p.avatar }, words: p.words ? wordsOf(p.id, p.content, 'local') : null,
      at: p.at, keys: [aboutKey(p.address), url, ...(JSON.parse(p.links) as string[]).filter(isFront).map(authorKey)],
      out: left !== null && (p.authorId === left.id || p.words === 1 || left.named.has(p.id)),
    })
  }
  for (const itemId of tx.prepare(BY_FEED).pluck().all(key) as string[]) {
    const item = projectItem(tx, itemId, { localAccountId: null }, publicUrl), by = item?.selectedAuthor
    if (!item?.act?.answer || !item.permalink || by?.kind !== 'remote_publisher') continue
    const site = siteOf(item.permalink), profile = by.person?.profile ?? null
    said.push({
      ids: [itemId], answer: item.act.answer, name: by.person?.name ?? by.displayName, site, url: item.permalink, picture: by.person?.picture ?? null, member: null, words: item.act.words ? wordsOf(itemId, item.content, 'remote') : null,
      at: item.updatedAt ?? item.publishedAt, keys: [aboutKey(item.permalink), ...(profile?.startsWith('/') ? [profile] : personKeys(by.person?.name ?? by.displayName, profile, site))],
      out: left !== null && (left.sites.has(site) || item.act.words || left.named.has(itemId)),
    })
  }
  if (about.post) {
    for (const w of tx.prepare(BY_WEBMENTION).all(about.post) as { id: string; page: string; site: string; name: string; authorUrl: string; words: number; answer: Rsvp; at: string; picture: string | null }[]) {
      said.push({ ids: [w.id], answer: w.answer, name: w.name, site: w.site, url: w.page, picture: w.picture, member: null, words: null, at: w.at, keys: [aboutKey(w.page), ...personKeys(w.name, w.authorUrl, w.site)], out: left !== null && (left.sites.has(w.site) || w.words === 1) })
    }
  }
  const seen = new Set<string>(), latest: Said[] = []
  for (const a of said.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))) {
    if (!a.member && onSites.has(a.keys[0])) continue
    const had = a.keys.some((k) => seen.has(k))
    for (const k of a.keys) seen.add(k)
    if (!had) latest.push(a)
    // One answer that came by feed and by webmention: the feed knows the face, and either may have the words.
    else for (const l of latest) {
      if (l.keys[0] === a.keys[0]) { l.picture ??= a.picture; l.out ||= a.out }
      if (l.keys.some((k) => a.keys.includes(k))) l.ids.push(...a.ids)
    }
  }
  return latest.reverse().filter((a) => !a.out).map(({ at: _, keys: __, out: ___, ids, ...goer }) => (left ? { ...goer, ids } : goer))
}
