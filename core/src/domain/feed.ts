import type { Tell, Told } from '../conversations/told.ts'
import { generateRssFeed, generateJsonFeed } from 'feedsmith'
import type { WebSubMode } from '../config.ts'
import type { LogicalItemDto, TimelineLens } from '../logical/types.ts'
import { tagPath } from '@rsc/render/src/hashtags.ts'
import { renderMarkdown } from '@rsc/render/src/render.ts'
import { normalizePermalink } from '../logical/roots.ts'
import { safeReplyRef } from '../logical/projector.ts'
import { ACT_CLASS, attr } from '../logical/acts.ts'
import { eventHtml, eventMarkdown } from '../logical/event-text.ts'

// A name for what only RSC says in feeds; nothing has to be there.
export const RSC_NS = 'https://github.com/rmdes/rsc/ns'

export interface FeedContext {
  publicUrl: string | null
  hubUrl: string | null
  rssCloud: boolean
  told?: Tell // the answers that are no posts
}

// A personal feed's channel identity — all renderRssFeed/renderJsonFeed read of
// the account.
export type FeedChannel = { handle: string; displayName: string }

// A local account feed's channel: the newest item's local display name, else
// `fallbackName` (an empty feed has no item to read it from). The pulled routes
// pass the handle AS REQUESTED (v1 parity: /users/Alice/feed.xml of an empty feed
// is titled "Alice"); push passes the stored handle, which is exactly what a pull
// of its own topic URL requests. One helper, so the two cannot diverge.
export function feedChannel(handle: string, items: LogicalItemDto[], fallbackName: string = handle): FeedChannel {
  const a = items[0]?.selectedAuthor
  return { handle, displayName: a?.kind === 'local' && a.displayName ? a.displayName : fallbackName }
}

// The guid an item carries on the wire before localGuid's permalink rule. A
// remote item re-emits its ORIGIN wire guid, so the peer dedupes its own item back
// (v1 parity: posts.guid); a local item — or a remote one with no stored origin
// guid — uses its id. (Local items never have an originGuid.)
function wireGuid(d: LogicalItemDto): string {
  return d.origin === 'remote' && d.originGuid !== null ? d.originGuid : d.id
}

// An item's author as the renderers name it. A remote publisher has no handle
// here, and its feed is its origin's (canonicalFeedUrl, possibly unknown).
function authorOf(d: LogicalItemDto): { displayName: string; handle: string; feedUrl: string | null } {
  const a = d.selectedAuthor
  return a.kind === 'local'
    ? { displayName: a.displayName, handle: a.handle, feedUrl: null }
    : { displayName: a.displayName, handle: '', feedUrl: a.canonicalFeedUrl }
}

// The emitted identity of a LOCAL post. A post created under a public URL
// stored permalink = `${publicUrl}/post/${id}` (service.ts) — that stored url IS the
// permalink and becomes a bare <guid> (rss.chat's convention, which our ingest
// already honors, and which Dave's threadwalker string-compares). A post with
// no stored url keeps its UUID guid with isPermaLink="false" (a bare non-URL
// guid would be a lie, and that post emits no <link> either — consistent).
// PIN (feedsmith 2.9.6): the URL branch omits the isPermaLink key entirely —
// isPermaLink:true would serialize an attribute that breaks the walker.
export function localGuid(d: LogicalItemDto): { value: string; isPermaLink?: false } {
  return d.permalink !== null ? { value: d.permalink } : { value: wireGuid(d), isPermaLink: false }
}

// The emitted <guid> VALUE for injector keying — the same string the render
// paths put in the <guid> element. Local posts use their permalink (localGuid);
// remote posts keep their origin guid. Use this at EVERY injector call site so
// the remote guard can't be forgotten when a new one is added.
export function emittedGuid(d: LogicalItemDto): string {
  return d.origin === 'local' ? localGuid(d).value : wireGuid(d)
}

export function feedUrls(publicUrl: string, handle: string): { xml: string; json: string } {
  return { xml: `${publicUrl}/users/${handle}/feed.xml`, json: `${publicUrl}/users/${handle}/feed.json` }
}

export function firehoseUrl(publicUrl: string): string {
  return `${publicUrl}/users/rss.xml`
}

// The comments feed for one item. Shared so a feed's advertised
// source:comments feedUrl and that feed's own self-pointer cannot disagree.
export function commentsFeedUrl(publicUrl: string, id: string): string {
  return `${publicUrl}/post/${id}/comments.xml`
}

export function urlPort(u: URL): number {
  return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
}

export function hubLinkUrl(websub: WebSubMode, publicUrl: string | null): string | null {
  if (websub.mode === 'external') return websub.hubUrl
  if (websub.mode === 'self' && publicUrl) return `${publicUrl}/hub`
  return null
}

// Channel link is required by RSS 2.0; without a configured public URL there
// is no honest absolute URL, so use an explicitly-invalid placeholder host.
function channelLink(ctx: FeedContext, handle: string): string {
  return ctx.publicUrl ? `${ctx.publicUrl}/users/${handle}` : `https://rsc.invalid/users/${handle}`
}

// Dual-emit reply metadata: source:inReplyTo (Textcasting; isPermaLink=false for
// non-permalink refs, per source-namespace docs) + thr:in-reply-to (RFC 4685).
export function replyWireElements(ref: string) {
  // Case-insensitive: a byte test called `HTTPS://…` a non-permalink and dropped the
  // href a threadwalker follows — re-creating #replyDoesntPointBack for a real URL.
  // Same idiom as ingest.ts httpOnly / acquisition.ts.
  const isUrl = /^https?:\/\//i.test(ref)
  return {
    sourceNs: { inReplyTo: { value: ref, ...(isUrl ? {} : { isPermaLink: false }) } },
    thr: { inReplyTos: [{ ref, ...(isUrl ? { href: ref } : {}) }] },
  }
}

// Dual contract per item: local posts emit rendered HTML + their markdown
// source; remote posts re-emit as stored (pass-through), incl. any captured
// source:markdown. Merges with replyWireElements' sourceNs (inReplyTo).
// The pictures of a post written here, which its text does not have. Not without a public
// address: nobody else could load them.
const pictures = (d: LogicalItemDto) => (d.origin === 'local' ? d.enclosures.filter((e) => /^https?:/.test(e.url)) : [])
// What the post does with another page, by its class for sites that know it. Only the address: a
// title would stay in feeds after that post is hidden.
const SAID = { reply: 'In reply to', repost: 'Reposted', like: 'Liked', bookmark: 'Bookmarked', quote: 'Quoted' }
export const GOES = { yes: 'Going', no: 'Not going', maybe: 'Might go', interested: 'Interested in going' }
const saidOf = ({ does, answer }: NonNullable<LogicalItemDto['act']>): string =>
  (does === 'rsvp' ? `<data class="p-rsvp" value="${answer!}">${GOES[answer!]}</data> to` : SAID[does])
const actHtml = ({ act }: LogicalItemDto): string =>
  (act?.url ? `<p>${saidOf(act)} <a class="${ACT_CLASS[act.does]}" href="${attr(act.url)}">${attr(act.url)}</a></p>` : '')
// Many readers show only the HTML, so the pictures are in it as well as attached.
const localHtml = (d: LogicalItemDto): string =>
  (d.event ? eventHtml(d.event, d.title ?? '') : actHtml(d)) + renderMarkdown(d.content ?? '') + pictures(d).map((e) => `<p><img src="${attr(e.url)}" alt="${attr(e.title ?? '')}"></p>`).join('')

export function itemContentFields(d: LogicalItemDto) {
  // EVERY render path funnels through here — the pulled feeds, push's fat-ping
  // bodies and the firehose-v1 JSON. safeReplyRef gates here as well as in the
  // projector: a renderer never trusts its input.
  const ref = safeReplyRef(d.inReplyToRef)
  const reply = ref ? replyWireElements(ref) : undefined
  const content = d.content ?? ''
  // An event's name and place are nowhere else in it.
  const markdown = d.origin === 'local' ? (d.event ? [eventMarkdown(d.event), content].filter(Boolean).join('\n\n') : content) : d.contentMarkdown ?? undefined
  const sourceNs = { ...(reply?.sourceNs ?? {}), ...(markdown ? { markdown } : {}) }
  return {
    description: d.origin === 'local' ? localHtml(d) : content,
    ...(pictures(d).length ? { enclosures: pictures(d).map((e) => ({ url: e.url, length: e.sizeBytes ?? 0, type: e.mimeType ?? 'image/jpeg' })) } : {}),
    ...(Object.keys(sourceNs).length ? { sourceNs } : {}),
    ...(d.tags.length ? { categories: d.tags.map((t) => ({ name: t.name })) } : {}),
    ...(reply?.thr ? { thr: reply.thr } : {}),
  }
}

// feedsmith hardcodes the http spelling of the source namespace (its `uris[0]`,
// node_modules/feedsmith/dist/namespaces/source/common/config.js) with no option to
// change it — but rss.chat, the reference implementation, declares https, and the
// validator flags http. A namespace name is an OPAQUE identifier compared by exact
// string match and is never dereferenced, so this is cosmetic to any parser that
// accepts both — feedsmith accepts all four spellings on the READ side (probed), so
// changing what we EMIT cannot break ingesting peers who still declare http.
// Replaces the FIRST occurrence only, which is always the <rss> root tag: it
// precedes every item, so a CDATA body containing this literal can never be hit.
// XML 1.0's Char production — the ONLY characters a well-formed document may contain:
//   Char ::= #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
// Our INGEST is more permissive than that. Measured 2026-08-08: a remote feed can
// land a raw NUL or U+FFFE — via plain RSS (raw bytes), via `&#xFFFE;`, or via JSON
// Feed — into content, title, source:markdown or an author name, and it survives
// into storage. Re-emitting it makes OUR OWN feed not-well-formed for every
// conformant reader, and silently, because our parser is lenient enough not to
// notice. One poisoned remote item otherwise breaks a whole feed — including the
// comments feed's CHANNEL title, which is built from the post body.
//
// Stripped rather than escaped: these are invisible control characters and
// noncharacters, so nothing a human reads is lost. Applied to the finished
// document because they can only ever come from DATA — feedsmith never emits one
// as markup — so removing them here is exactly equivalent to removing them from
// every input field, in one place instead of a dozen.
//
// This includes <guid>. Deterministic, so an advertised guid stays stable across
// renders; it may differ from what the ORIGIN advertised, but only for an item
// whose guid was already unusable — better than the feed failing to parse.
const XML_ILLEGAL = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu

// feedsmith puts CDATA on a line of its own, so the text began with a line break: whoever shows the first line of
// source:markdown, as Dave's threadwalker, showed nothing. Goes from one CDATA to the next, or a text with such a tag in it would be changed.
function tight(xml: string): string {
  let out = '', from = 0
  for (let at = xml.indexOf('<![CDATA['); at !== -1; at = xml.indexOf('<![CDATA[', from)) {
    const end = xml.indexOf(']]>', at) + 3
    if (end === 2) break
    out += (from ? xml.slice(from, at).trimStart() : xml.slice(from, at)).trimEnd() + xml.slice(at, end)
    from = end
  }
  return out + (from ? xml.slice(from).trimStart() : xml)
}

// feedUrl and feedTitle of source:inReplyTo (since 10/31/2026): whose post is answered, also for a reader that does not have it.
// By the place of the item, not by its guid: entries of two feeds can have the same one.
function withParentFeeds(xml: string, items: LogicalItemDto[], ctx: FeedContext): string {
  const mark = '<source:inReplyTo', edits = itemsOf(xml).flatMap(({ key, from, markup }, i) => {
    const d = items[i], feed = d?.parentFeed, guid = d && emittedGuid(d)
    const url = feed && (feed.handle ? ctx.publicUrl && feedUrls(ctx.publicUrl, feed.handle).xml : feed.url), at = markup.indexOf(mark)
    return url && at !== -1 && (key === guid || key === xmlAttrEscape(guid)) ? [{ at: from + at + mark.length, fragment: ` feedUrl="${xmlAttrEscape(url)}" feedTitle="${xmlAttrEscape(feed!.title)}"` }] : []
  })
  return withEdits(xml, edits)
}

// The single finishing step every RSS render path shares.
function finalizeRss(untidy: string, items: LogicalItemDto[], ctx: FeedContext): string {
  return withParentFeeds(tight(untidy), items, ctx)
    .replace('xmlns:source="http://source.scripting.com/"', 'xmlns:source="https://source.scripting.com/"')
    .replace(XML_ILLEGAL, '')
}

// Where a feed is, and where to register for its changes.
function channelAddresses(publicUrl: string, self: string, ctx: FeedContext) {
  const u = new URL(publicUrl)
  return {
    atom: { links: [{ href: self, rel: 'self', type: 'application/rss+xml' }, ...(ctx.hubUrl ? [{ href: ctx.hubUrl, rel: 'hub' }] : [])] },
    // feedsmith omits the empty registerProcedure — expected output
    ...(ctx.rssCloud ? { cloud: { domain: u.hostname, port: urlPort(u), path: '/rsscloud/pleaseNotify', registerProcedure: '', protocol: 'http-post' } } : {}),
    sourceNs: { self },
  }
}

// How many items each feed renders (setting `feed_item_limit`). Not clampLimit, which is
// for pages of the API and stops at 100.
export async function feedLimit(settings: { getSetting(key: string): Promise<string | undefined> }): Promise<number> {
  const n = Number(await settings.getSetting('feed_item_limit') ?? '50')
  return Number.isInteger(n) && n >= 1 ? n : 50
}

export function renderRssFeed(channel: FeedChannel, items: LogicalItemDto[], ctx: FeedContext): string {
  return finalizeRss(generateRssFeed(
    {
      title: channel.displayName,
      link: channelLink(ctx, channel.handle),
      description: `Posts by ${channel.displayName}`,
      ...(ctx.publicUrl ? channelAddresses(ctx.publicUrl, feedUrls(ctx.publicUrl, channel.handle).xml, ctx) : {}),
      items: items.map((d) => ({
        ...(d.title !== null ? { title: d.title } : {}), // Textcasting: never synthesize a title
        guid: localGuid(d),
        ...(d.permalink !== null ? { link: d.permalink } : {}),
        pubDate: d.publishedAt,
        ...(d.updatedAt ? { atom: { updated: d.updatedAt } } : {}),
        ...itemContentFields(d),
      })),
    },
    // lenient: type-level only — selects the DeepPartial<..., DateLike> overload so
    // ISO date *strings* type-check; generateRfc822Date accepts string|Date at
    // runtime regardless (probed), so this has no runtime effect.
    { lenient: true },
  ), items, ctx)
}

// The all-users firehose (rss.chat's /users/rss.xml convention): every LOCAL
// post, with RSS core <source> naming the item's author and linking their
// personal feed — the same element our ingest attributes rss.chat items by.
export function renderFirehoseRss(items: LogicalItemDto[], ctx: FeedContext): string {
  const host = ctx.publicUrl ? new URL(ctx.publicUrl).host : 'rsc.invalid'
  return finalizeRss(generateRssFeed(
    {
      title: `${host}: all posts`,
      link: ctx.publicUrl ?? 'https://rsc.invalid',
      description: `Posts from all users on ${host}`,
      ...(ctx.publicUrl ? channelAddresses(ctx.publicUrl, firehoseUrl(ctx.publicUrl), ctx) : {}),
      items: items.map((d) => ({
        ...(d.title !== null ? { title: d.title } : {}),
        guid: localGuid(d),
        ...(d.permalink !== null ? { link: d.permalink } : {}),
        pubDate: d.publishedAt,
        // RSS core <source>: the item's author and their personal feed. A removal
        // announced for a deleted account, or a person waiting for approval, has neither.
        ...(ctx.publicUrl && authorOf(d).handle ? { source: { title: authorOf(d).displayName, url: feedUrls(ctx.publicUrl, authorOf(d).handle).xml } } : {}),
        ...(d.updatedAt ? { atom: { updated: d.updatedAt } } : {}),
        ...itemContentFields(d),
      })),
    },
    { lenient: true },
  ), items, ctx)
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const xmlAttrEscape = (s: string) => xmlEscape(s).replace(/"/g, '&quot;')

// Shared injector core: feedsmith cannot serialize these sourceNs elements
// (probed: comments AND account are silently dropped), so they are injected
// into XML WE generated, keyed by the <guid> element value.
// ponytail: delete all of this the day feedsmith serializes them.
//
// Matching is per-ITEM, never document-wide: description and source:markdown are
// emitted as verbatim CDATA, so a remote body can contain any bytes at all —
// `>OTHER-GUID</guid>`, a whole fake `<item>`, even a stray `</item>`. A
// first-hit search over the raw document let such a body steal another item's
// source:comments (demonstrated; the ad landed in the quoting item). So: blank
// every CDATA span in a length-preserving SEARCH COPY (indices stay 1:1 with the
// original, and spaces can't open a tag), walk the item spans of that copy, and
// key each item by the guid text at its OWN <guid> offsets read from the
// original. A body can then no longer influence any item's key or boundary.
function injectItemElements(xml: string, ads: Array<{ guid: string; fragment: string }>): string {
  const closeOf = new Map<string, number>()
  // First item wins.
  for (const { key, from, markup } of itemsOf(xml)) if (!closeOf.has(key)) closeOf.set(key, from + markup.length - '</item>'.length)
  const edits = ads.flatMap((ad) => {
    const at = closeOf.get(ad.guid) ?? closeOf.get(xmlAttrEscape(ad.guid))
    return at === undefined ? [] : [{ at, fragment: ad.fragment }]
  })
  if (!edits.length) return xml
  const out = withEdits(xml, edits)
  const root = out.slice(out.indexOf('<rss'), out.indexOf('>', out.indexOf('<rss')) + 1), lacks = (ns: string): boolean => !root.includes(`xmlns:${ns}=`)
  const needed = (lacks('source') ? 'xmlns:source="https://source.scripting.com/" ' : '') + (lacks('rsc') && edits.some((e) => e.fragment.includes('rsc:')) ? `xmlns:rsc="${RSC_NS}" ` : '')
  return needed ? out.replace('<rss ', `<rss ${needed}`) : out
}

// Each item of a feed made here, its texts blanked. key: its guid, CDATA-form raw or plain-form as escaped on the wire.
function itemsOf(xml: string): { key: string; from: number; markup: string }[] {
  const scan = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => ' '.repeat(m.length))
  return [...scan.matchAll(/<item\b[^>]*>[\s\S]*?<\/item>/g)].flatMap((item) => {
    const guid = /<guid\b[^>]*>([\s\S]*?)<\/guid>/.exec(item[0])
    if (!guid) return []
    const from = item.index + guid.index + guid[0].length - guid[1].length - '</guid>'.length
    const inner = xml.slice(from, from + guid[1].length).trim()
    return [{ key: /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(inner)?.[1] ?? inner, from: item.index, markup: item[0] }]
  })
}

function withEdits(xml: string, edits: { at: number; fragment: string }[]): string {
  let out = '', cut = 0
  for (const e of edits.sort((a, b) => a.at - b.at)) { out += xml.slice(cut, e.at) + e.fragment; cut = e.at }
  return out + xml.slice(cut)
}

// version: an attribute of RSC's own, for another RSC: whether the answers that are no posts are still those it has read.
export function injectSourceComments(xml: string, ads: Array<{ guid: string; count: number; feedUrl: string; version?: string }>): string {
  return injectItemElements(xml, ads.map((ad) => ({ guid: ad.guid, fragment: `<source:comments count="${ad.count}" feedUrl="${xmlAttrEscape(ad.feedUrl)}"${ad.version ? ` rsc:version="${ad.version}"` : ''}/>` })))
}
// If they cannot be read, the feed is the posts all the same.
function moreOf(items: LogicalItemDto[], ctx: FeedContext) {
  try {
    return ctx.told?.more(items.filter((d) => d.origin === 'local').map((d) => d.id))
  } catch (err) {
    console.error(err)
  }
}
// source:comments for every item with direct replies, keyed by the item's EMITTED
// guid. One function for the pulled routes AND push's fat-ping bodies, so both
// count replies the same way (the projector's directReplyCount).
export function injectReplyCounts(xml: string, items: LogicalItemDto[], ctx: FeedContext): string {
  if (!ctx.publicUrl) return xml
  const pub = ctx.publicUrl, more = moreOf(items, ctx)
  return injectSourceComments(xml, items.flatMap((d) => {
    const extra = more?.get(d.id), count = d.directReplyCount + (extra?.count ?? 0)
    return count || extra ? [{ guid: emittedGuid(d), count, feedUrl: commentsFeedUrl(pub, d.id), version: extra?.version }] : []
  }))
}
// The author's canonical feed URL for a core <source> element: a remote author's
// own origin feed; a local author's feed on this instance (needs publicUrl).
function authorSourceUrl(author: { handle: string; feedUrl: string | null }, ctx: FeedContext): string | null {
  return author.feedUrl ?? (ctx.publicUrl ? feedUrls(ctx.publicUrl, author.handle).xml : null)
}

// A post of whoever: a member's or a feed's.
function anyItem(d: LogicalItemDto, ctx: FeedContext) {
  const author = authorOf(d)
  const srcUrl = authorSourceUrl(author, ctx)
  const guid = wireGuid(d)
  return {
    ...(d.title !== null ? { title: d.title } : {}),
    // Unlike the other two RSS paths, replies here can be remote (a
    // cross-instance reply resolves onto our local post) — only local
    // items get the permalink-guid treatment; a remote item's guid VALUE
    // must stay the wire guid verbatim, never swapped to the permalink.
    // Identity, NOT url-shape: acquisition.ts:258 stores the wire guid and
    // DISCARDS the origin's isPermaLink, so a shape test would promote a
    // WordPress-style <guid isPermaLink="false">https://x/?p=1</guid> to a
    // permalink the origin denied. guid === url is provable from stored data.
    // Omits the attribute rather than emitting isPermaLink="true" (feed.ts:60).
    // p.url is already normalizePermalink'd (roots.ts: fragment stripped,
    // URL-canonicalized) while p.guid is the raw wire value — comparing them
    // unnormalized rejects a legal fragment-bearing permalink guid whose
    // <link> is identical. Normalize ONLY the comparison; the emitted VALUE
    // stays p.guid verbatim (never swapped to p.url or a normalized form).
    guid: d.origin === 'local' ? localGuid(d) : { value: guid, ...((normalizePermalink(guid) ?? guid) === (normalizePermalink(d.permalink) ?? d.permalink) ? {} : { isPermaLink: false }) },
    ...(d.permalink !== null ? { link: d.permalink } : {}),
    pubDate: d.publishedAt,
    // RSS core <source>: the reply's author + their feed. Dave's fixed
    // threadwalker (issue #14) reads the author from here, and a comments
    // feed has no single-author channel to fall back to — so a reply
    // without it walks as "?". Mirrors renderFirehoseRss.
    ...(srcUrl ? { source: { title: author.displayName, url: srcUrl } } : {}),
    ...itemContentFields(d),
  }
}

export function renderTagFeed({ tag, author, publisher }: Extract<TimelineLens, { kind: 'tag' }>, items: LogicalItemDto[], ctx: FeedContext): string {
  const query = author ? `?author=${encodeURIComponent(author.handle)}` : publisher ? `?publisher=${encodeURIComponent(publisher.id)}` : '', whose = (author ?? publisher)?.displayName
  const host = ctx.publicUrl ? new URL(ctx.publicUrl).host : 'rsc.invalid', page = `${ctx.publicUrl ?? 'https://rsc.invalid'}${tagPath(tag)}`
  return finalizeRss(generateRssFeed(
    {
      title: whose ? `#${tag} from ${whose}` : `#${tag} on ${host}`, link: page + query, description: whose ? `Posts from ${whose} with the tag #${tag}` : `All public posts on ${host} with the tag #${tag}`,
      ...(ctx.publicUrl ? { atom: { links: [{ href: `${page}/feed.xml${query}`, rel: 'self', type: 'application/rss+xml' }] } } : {}),
      items: items.map((d) => anyItem(d, ctx)),
    },
    { lenient: true },
  ), items, ctx)
}

// about: what else RSC says of an entry, by its guid: of an answer that is no post, who it is from; of a reply, which of those it answers.
export function injectAuthors(xml: string, about: { guid: string; author?: Told; answers?: string }[]): string {
  return injectItemElements(xml, about.map(({ guid, author: a, answers }) => ({
    guid,
    fragment: (a ? `<rsc:author${[['network', a.network], ['handle', a.handle], ['url', a.profile], ['picture', a.picture]].map(([k, v]) => (v ? ` ${k}="${xmlAttrEscape(v)}"` : '')).join('')}/>` : '') + (answers ? `<rsc:answers>${xmlEscape(answers)}</rsc:answers>` : ''),
  })))
}

// at: the address of this feed, when it is that of an answer or the one of the whole conversation.
export function renderCommentsFeed(item: LogicalItemDto, replies: LogicalItemDto[], ctx: FeedContext, at = ''): string {
  const body = item.content ?? '' // load-bearing ?? '': Array.from(null) would throw
  const chars = Array.from(body) // code-point safe: .length/.slice on a string split surrogate pairs
  const label = item.title ?? (chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : body)
  const named = label ? `"${label}"` : 'a post without words'
  const self = ctx.publicUrl ? commentsFeedUrl(ctx.publicUrl, item.id) + at : null
  return finalizeRss(generateRssFeed(
    {
      title: `Comments on ${named}`,
      link: item.permalink ?? ctx.publicUrl ?? 'https://rsc.invalid',
      description: `Replies to ${named}`,
      ...(self ? { atom: { links: [{ href: self, rel: 'self', type: 'application/rss+xml' }] } } : {}),
      ...(self ? { sourceNs: { self } } : {}),
      items: replies.map((d) => anyItem(d, ctx)),
    },
    { lenient: true },
  ), replies, ctx)
}

export function renderJsonFeed(channel: FeedChannel, items: LogicalItemDto[], ctx: FeedContext): string {
  const feed = generateJsonFeed(
    {
      title: channel.displayName,
      description: `Posts by ${channel.displayName}`,
      ...(ctx.publicUrl ? { feed_url: feedUrls(ctx.publicUrl, channel.handle).json } : {}),
      ...(ctx.hubUrl ? { hubs: [{ type: 'WebSub', url: ctx.hubUrl }] } : {}),
      items: items.map((d) => ({
        id: localGuid(d).value,
        ...(d.title !== null ? { title: d.title } : {}),
        ...(d.origin === 'local'
          ? {
              content_html: localHtml(d), content_text: d.content ?? '',
              ...(pictures(d).length ? { attachments: pictures(d).map((e) => ({ url: e.url, mime_type: e.mimeType ?? 'image/jpeg', ...(e.title ? { title: e.title } : {}), size_in_bytes: e.sizeBytes ?? 0 })) } : {}),
            }
          : { content_text: d.content ?? '' }),
        ...(d.permalink !== null ? { url: d.permalink } : {}),
        ...(d.tags.length ? { tags: d.tags.map((t) => t.name) } : {}),
        date_published: d.publishedAt,
        ...(d.updatedAt ? { date_modified: d.updatedAt } : {}),
      })),
    },
    // lenient: type-level only — see renderRssFeed; generateJsonFeed's JS impl
    // ignores options entirely, so this has no runtime effect either.
    { lenient: true },
  )
  return JSON.stringify(feed, null, 1) // generateJsonFeed returns an OBJECT (probed)
}
