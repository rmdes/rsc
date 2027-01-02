// Reading in other apps (https://indieweb.org/Microsub-spec): the member's channels as they are in RSC, for an app they
// allowed (plan 2027-01-02-microsub). What an app changes here changes the same rows as RSC's own pages.
import { randomUUID } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { decodeCursor, encodeCursor } from '../domain/cursor.ts'
import type { FeedChoice } from '../domain/check-feed.ts'
import { GOES } from '../domain/feed.ts'
import { typedAddress } from '../domain/fetch-page.ts'
import { localHandleForUrl } from '../domain/opml.ts'
import type { Service } from '../domain/service.ts'
import type { SubscribeResult } from '../domain/source-repository.ts'
import type { SourceService } from '../domain/source-service.ts'
import { normalizeSourceUrl } from '../domain/source-url.ts'
import type { User } from '../domain/types.ts'
import { FEEDS, PEOPLE, type Followed } from '../logical/channels.ts'
import { eventHtml } from '../logical/event-text.ts'
import type { ForYouEntry } from '../logical/projector.ts'
import type { LogicalStore, ReadSeam } from '../logical/store.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { isNewer } from '../logical/unread.ts'
import { webUrl } from '../webmentions/rules.ts'
import { answers, createDoor, fieldsOf, limited, need, OPEN, Refused, say, wrong } from './door.ts'
import type { App, Apps, Right } from './store.ts'

const NOTIFICATIONS = 'notifications' // the name is the standard's; here it is For you
const USUAL = 20, MOST = 100
const MAX_FORM = 64 * 1024
const MAX_IDS = 500
const OFFERED_MS = 10 * 60_000

type Jf2 = Record<string, unknown>
interface Page { items: Jf2[]; paging: { before?: string; after?: string } }

// entry=1, entry[]=1&entry[]=2 or entry[0]=1, as the apps say it.
const every = (q: URLSearchParams, name: string): string[] =>
  [...q].filter(([k]) => k === name || (k.startsWith(`${name}[`) && /^\[\d*\]$/.test(k.slice(name.length)))).map(([, v]) => v)
const filled = (o: Jf2): Jf2 => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))

// Of HTML that is clean already.
const said = (html: string): Jf2 | null => (html.trim() ? { text: plaintext(html), html } : null)

export function mountMicrosub(app: Hono, { service, sources, publicUrl, apps, limit, store }: {
  service: Service
  sources: SourceService
  publicUrl: string
  apps: Apps
  limit: MiddlewareHandler // of following
  store: LogicalStore
}): void {
  const enter = createDoor({ apps, service })
  const may = (a: App, right: Right): void => need(a, right, 403)
  const profile = (handle: string): string => `${publicUrl}/u/${encodeURIComponent(handle)}`
  const whole = (address: string | null): string | null => (address?.startsWith('/') ? publicUrl + address : address)
  const noChannel = (): Refused => new Refused(404, 'not_found', 'You have no such channel.')

  // ---- posts ----

  function authorOf({ selectedAuthor: a, permalink }: LogicalItemDto): Jf2 {
    const card = a.kind === 'local' ? { name: a.displayName, url: profile(a.handle), photo: a.avatar && `${profile(a.handle)}/avatar.jpg?v=${a.avatar}` }
      : a.person ? { name: a.person.name, url: whole(a.person.profile), photo: whole(a.person.picture) }
      : { name: a.displayName, url: webUrl(permalink) && new URL('/', permalink!).href, photo: a.logo }
    return filled({ type: 'card', ...card })
  }

  // What a post is about, as the apps show it: by its address. A post here in full, of a page what RSC read of it.
  function refsOf(tx: ReadSeam, d: LogicalItemDto, me: User): Jf2 | null {
    const at = d.act?.url ?? d.replyAddress ?? d.replyContext?.url, here = d.act?.item && !d.act.gone ? tx.projectItem(d.act.item.id, { localAccountId: me.id }) : undefined
    if (!at) return null
    if (here) {
      const { _id, _is_read, refs, ...post } = entryOf(tx, here, me, true, false)
      return { [at]: { ...post, url: at } }
    }
    const page = d.pageCard ?? (d.linkCard?.url === at ? d.linkCard : null), asked = d.replyContext
    if (page) return { [at]: filled({ type: 'entry', url: at, name: page.title, content: page.summary ? { text: page.summary } : null, author: filled({ type: 'card', name: ('author' in page && page.author?.name) || page.site, url: 'author' in page ? page.author?.url : null }), photo: typeof page.picture === 'string' ? [whole(page.picture)] : [] }) }
    return asked?.snippet && asked.url === at ? { [at]: filled({ type: 'entry', url: at, content: { text: asked.snippet }, author: asked.authorLabel ? { type: 'card', name: asked.authorLabel } : null }) } : null
  }

  function entryOf(tx: ReadSeam, d: LogicalItemDto, me: User, isRead: boolean, withRefs = true): Jf2 {
    const html = (d.act?.does === 'rsvp' && !d.content?.trim() ? `<p>${GOES[d.act.answer!]}</p>` : '') + (d.event ? eventHtml(d.event, d.title ?? '') : '') + renderPostHtml({ content: d.content ?? '', contentMarkdown: d.contentMarkdown, source: d.origin })
    const files = (kind: string) => d.enclosures.filter((e) => e.mimeType?.startsWith(`${kind}/`)).map((e) => whole(e.url))
    const about = d.act?.url ? [d.act.url] : [], does = d.act?.does
    return filled({
      type: 'entry', _id: d.id, _is_read: isRead, published: d.publishedAt, updated: d.updatedAt,
      url: d.permalink ?? (d.origin === 'local' ? `${publicUrl}/post/${d.id}` : null),
      name: d.titleIsText ? null : d.title, author: authorOf(d), content: said(html),
      category: d.tags.map((t) => t.name), photo: files('image'), video: files('video'), audio: files('audio'),
      'like-of': does === 'like' ? about : [], 'repost-of': does === 'repost' ? about : [], 'bookmark-of': does === 'bookmark' ? about : [], 'quotation-of': does === 'quote' ? d.act!.url : null, // not a list: Monocle looks for its words by it
      'in-reply-to': does === 'reply' || does === 'rsvp' ? about : [d.replyAddress ?? d.replyContext?.url].filter(Boolean), rsvp: does === 'rsvp' ? d.act!.answer : null, refs: withRefs ? refsOf(tx, d, me) : null,
    })
  }

  // ---- timelines ----

  interface Asked { after: string | null; before: string | null; limit: number; unreadOnly: boolean }
  const placed = (cursor: string | null, size: number): readonly string[] | null => {
    if (!cursor) return null
    const tuple = decodeCursor(cursor)?.tuple
    if (tuple?.length !== size) throw wrong('RSC did not give that cursor.')
    return tuple
  }
  const place = (cursor: string | null) => { const t = placed(cursor, 2); return t && { at: t[0], id: t[1] } }

  // `before`: only what is newer than that, the newest first, as in the standard's example. So a page is read from the top and ends there.
  function timeline(tx: ReadSeam, me: User, channel: string, asked: Asked): Page {
    const from = place(asked.after), until = place(asked.before), viewer = { localAccountId: me.id }
    let ids: string[], items: LogicalItemDto[], more: string | null = null
    if (asked.unreadOnly) {
      const rows = tx.unreadIn(me.id, channel).filter((r) => !from || isNewer(from, r)), page = rows.slice(0, asked.limit)
      ids = page.map((r) => r.id)
      items = ids.map((id) => tx.projectItem(id, viewer)).filter((i) => i !== undefined)
      if (rows.length > page.length) more = encodeCursor(1, [page.at(-1)!.at, page.at(-1)!.id])
    } else {
      const page = tx.projectTimeline({
        lens: { kind: 'channel', account: { id: me.id, handle: me.handle, displayName: me.displayName }, channel }, limit: asked.limit, viewer,
        before: from && { version: 1, timelineSortAt: from.at, logicalItemId: from.id },
      })
      items = page.timeline
      more = page.nextCursor
    }
    const shown = until ? items.filter((i) => { const p = tx.placeOf(i.id); return p !== null && isNewer(p, until) }) : items
    const { unread } = tx.unreadOf(me.id, shown.map((i) => i.id)), first = shown.length ? tx.placeOf(shown[0].id) : null
    return {
      items: shown.map((i) => entryOf(tx, i, me, !unread.has(i.id))),
      paging: { ...(first && { before: encodeCursor(1, [first.at, first.id]) }), ...(more && shown.length === items.length && { after: more }) },
    }
  }

  // For you keeps one point in time up to which all is seen, so an entry's id there is its arrival.
  function notifications(tx: ReadSeam, me: User, asked: Asked): Page {
    const until = placed(asked.before, 2)?.[0], page = tx.projectForYou({ userId: me.id, before: asked.after, limit: asked.limit })
    const isNew = (e: ForYouEntry) => page.seenAt === null || e.arrivedAt > page.seenAt
    const shown = page.entries.filter((e) => (!until || e.arrivedAt > until) && (!asked.unreadOnly || isNew(e)))
    const idOf = (e: ForYouEntry) => encodeCursor(1, [e.arrivedAt, e.item?.id ?? e.response?.id ?? e.there!.key])
    const items = shown.map((e) => {
      const own = { _id: idOf(e), _is_read: !isNew(e) }
      const at = e.yours && `${publicUrl}/post/${e.yours.id}`, yours = at && e.why === 'reply' ? { 'in-reply-to': [at], refs: { [at]: { type: 'entry', url: at, content: { text: e.yours!.text }, author: { type: 'card', name: me.displayName, url: profile(me.handle) } } } } : {}
      if (e.item) return { ...entryOf(tx, e.item, me, !isNew(e)), ...yours, ...own }
      const r = e.response, a = e.there
      return filled({
        type: 'entry', ...own, url: r?.page ?? a!.url, published: r?.publishedAt ?? a!.publishedAt, ...yours,
        author: filled({ type: 'card', name: r ? r.authorName || r.site : a!.name || a!.handle, url: r ? r.authorUrl : a!.profile, photo: r ? r.picture : a!.picture }),
        // What a site says is its HTML, and a stranger's. From the networks RSC keeps plain text.
        content: r ? said(renderPostHtml({ content: r.content, source: 'remote' })) : a!.text ? { text: a!.text } : null,
      })
    })
    return { items, paging: { ...(shown.length && { before: idOf(shown[0]) }), ...(page.nextCursor && shown.length === page.entries.length && { after: page.nextCursor }) } }
  }

  // ---- what one follows ----

  type Listed = Followed & { url: string; name: string; photo?: string | null }
  // Tags have no address to follow: RSC's own pages have them.
  async function followed(me: User): Promise<Listed[]> {
    const { localFollows, sourceSubscriptions } = await sources.ownerFollowing(me.id)
    const people = new Map(localFollows.map((p) => [p.id, { url: profile(p.handle), name: p.displayName, photo: p.avatar && `${profile(p.handle)}/avatar.jpg?v=${p.avatar}` }]))
    const feeds = new Map(sourceSubscriptions.map((s) => [s.sourceId, { url: s.url, name: s.name ?? new URL(s.url).hostname, photo: s.logo }]))
    return store.channels(me.id).follows.flatMap((f) => {
      const known = f.kind === 'person' ? people.get(f.ref) : f.kind === 'feed' ? feeds.get(f.ref) : undefined
      return known ? [{ ...f, ...known }] : []
    })
  }
  const feedOf = (f: { url: string; name?: string | null; photo?: string | null; waiting?: boolean }): Jf2 =>
    filled({ type: 'feed', url: f.url, name: f.waiting ? `${f.name} (waits for an admin)` : f.name, photo: f.photo })

  // Undefined: no address of a profile here. Null: nobody is there.
  async function memberAt(typed: string): Promise<User | null | undefined> {
    const url = typedAddress(typed) ?? '', page = url.startsWith(`${publicUrl}/u/`) ? /^([\w.-]+)\/?$/.exec(url.slice(publicUrl.length + 3))?.[1] : undefined
    const handle = (page ?? localHandleForUrl(url, publicUrl))?.toLowerCase() // of the profile, or of its feed
    if (handle === undefined) return undefined
    const user = await service.getPublicUser(service.people.movedTo(handle) ?? handle)
    return user?.kind === 'local' ? user : null
  }
  const own = (f: Followed): string[] => f.channels.filter((id) => id !== PEOPLE)

  // Of what one follows, by an address as the app has it: a member perhaps by an old name.
  async function named(me: User, typed: string): Promise<{ found?: Listed; member: User | null | undefined }> {
    const list = await followed(me), member = await memberAt(typed)
    const same = (url: string): string | null => { try { return normalizeSourceUrl(url).replace(/\/$/, '') } catch { return null } }, url = same(typedAddress(typed) ?? '')
    return { member, found: list.find((f) => (member ? f.kind === 'person' && f.ref === member.id : url !== null && same(f.url) === url)) }
  }
  const onlyPeople = (): Refused => wrong('Only people are in People. Choose another channel.')

  // What a search found, for a while: to follow it RSC need not read it again.
  const offered = new Map<string, { urls: Set<string>; until: number }>()
  async function look(me: User, typed: string): Promise<FeedChoice[]> {
    const now = Date.now(), choices = await sources.look(me.id, typed)
    if (!Array.isArray(choices)) throw new Refused(429, 'invalid_request', choices.error)
    for (const [id, o] of offered) if (o.until <= now || offered.size >= 1000) offered.delete(id)
    if (choices.length) offered.set(me.id, { urls: new Set([...(offered.get(me.id)?.urls ?? []), ...choices.map((c) => c.url)].slice(-100)), until: now + OFFERED_MS })
    return choices
  }

  async function follow(me: User, channel: string, typed: string, moves: boolean): Promise<Jf2> {
    const { found, member } = await named(me, typed)
    let now = found
    if (!now) {
      if (member === null) throw wrong('There is nobody at that address.')
      let url = typed
      if (member) url = `${publicUrl}/users/${member.handle}/feed.xml` // as subscribing knows it
      else {
        const o = offered.get(me.id)
        if (!(o && o.until > Date.now() && o.urls.has(typed))) {
          // A page may name several feeds: the one that was asked for, or else the one RSC would pick.
          const choices = await look(me, typed), choice = choices.find((c) => c.url === typed) ?? choices.find((c) => c.picked) ?? choices[0]
          if (!choice) throw wrong('RSC found no feed at that address.')
          url = choice.url
        }
        if (channel === PEOPLE && !store.snapshot((tx) => tx.isPersonsFeed(url))) throw onlyPeople()
      }
      const result = await sources.subscribeByUrl(me, url, randomUUID(), { check: false }), ref = refOf(result)
      if (!ref) throw wrong(WHY[result.kind] ?? 'RSC cannot follow that address.')
      now = (await followed(me)).find((f) => f.ref === ref)
      if (!now) throw wrong('RSC cannot follow that address.')
    } else if (channel === PEOPLE && !now.isPerson) throw onlyPeople()
    // A person is in People by itself, and may stand in others, Feeds too, whether from here or from a connected site.
    if (now.isPerson || moves) store.setLinks(me.id, now.kind, now.ref, [...(moves ? [] : own(now)), ...(channel === PEOPLE ? [] : [channel])])
    else store.sortFeeds(me.id, channel, [now.ref], true)
    return feedOf(now)
  }
  const refOf = (r: SubscribeResult): string | null => (r.kind === 'source' ? r.subscription.sourceId : r.kind === 'local' ? r.follow.id : null)
  const WHY: Partial<Record<SubscribeResult['kind'], string>> = { cap: 'You follow as many feeds as this site allows.', waiting: 'An admin has to approve your account first.' }

  // Out of its last channel it ends: an app has one button for both. A person is in People too, so there it ends, and elsewhere not.
  async function unfollow(me: User, channel: string, url: string): Promise<void> {
    const f = (await named(me, url)).found
    if (!f || !f.channels.includes(channel)) throw wrong('You do not follow that in this channel.')
    const rest = f.channels.filter((id) => id !== channel)
    if (rest.length && channel !== PEOPLE) return void store.setLinks(me.id, f.kind, f.ref, rest)
    if (f.kind === 'feed') return void await sources.unsubscribeAll(me.id, [f.ref])
    const person = await service.getUser(f.ref)
    if (person) await service.removeFollow(me.id, person)
  }

  // ---- the requests ----

  const no = (action: string | null): Refused => wrong(action === 'mute' || action === 'unmute' || action === 'block' || action === 'unblock' ? 'RSC has no muting or blocking for members.'
    : action === 'preview' ? 'RSC shows no preview of a feed.' : 'RSC does not know that action.')
  const channelIn = (me: User, q: URLSearchParams): string => {
    const id = q.get('channel') ?? ''
    if (!store.hasChannel(me.id, id)) throw noChannel()
    return id
  }

  async function search(me: User, q: URLSearchParams): Promise<Jf2> {
    if (q.has('channel')) throw wrong('RSC does not search in posts. Without a channel it looks for feeds.')
    const typed = (q.get('query') ?? '').trim(), member = await memberAt(typed)
    if (member !== undefined) return { results: member ? [feedOf({ url: profile(member.handle), name: member.displayName })] : [] }
    return { results: (await look(me, typed)).map((f) => feedOf({ url: f.url, name: f.title })) }
  }

  app.get('/microsub', answers(async (c) => {
    const { app: a, me } = await enter(c)
    may(a, 'read')
    const q = new URL(c.req.url).searchParams
    switch (q.get('action')) {
      case 'channels': {
        const { channels } = store.channels(me.id)
        return c.json({ channels: [{ uid: NOTIFICATIONS, name: 'Notifications', unread: store.snapshot((tx) => tx.countForYou(me.id)) }, ...channels.map(({ id, name, unread }) => ({ uid: id, name, unread }))] }, 200, OPEN)
      }
      case 'timeline': {
        const n = Number(q.get('limit') ?? USUAL), asked = { after: q.get('after') || null, before: q.get('before') || null, limit: Number.isInteger(n) && n > 0 ? Math.min(n, MOST) : USUAL, unreadOnly: q.get('is_read') === 'false' }
        if (q.has('source')) throw wrong('RSC cannot show a single feed of a channel.')
        if (q.get('channel') === NOTIFICATIONS) return c.json(store.snapshot((tx) => notifications(tx, me, asked)), 200, OPEN)
        const channel = channelIn(me, q)
        return c.json(store.snapshot((tx) => timeline(tx, me, channel, asked)), 200, OPEN)
      }
      case 'follow': {
        if (q.get('channel') === NOTIFICATIONS) return c.json({ items: [] }, 200, OPEN)
        const channel = channelIn(me, q)
        return c.json({ items: (await followed(me)).filter((f) => f.channels.includes(channel)).map(feedOf) }, 200, OPEN)
      }
      case 'search':
        may(a, 'follow')
        return limited(c, limit, async () => c.json(await search(me, q), 200, OPEN))
      default: throw no(q.get('action'))
    }
  }))

  app.post('/microsub', bodyLimit({ maxSize: MAX_FORM, onError: (c) => say(c, 413, 'invalid_request', 'That is too much.') }), answers(async (c) => {
    if (!/^application\/x-www-form-urlencoded\b/i.test(c.req.header('content-type') ?? '')) throw wrong('Send a form.')
    const q = fieldsOf(await c.req.text()), { app: a, me } = await enter(c, q.get('access_token') ?? undefined)
    // An app may leave the action in the address.
    for (const [k, v] of new URL(c.req.url).searchParams) if (!q.has(k) && k !== 'access_token') q.append(k, v)
    const method = q.get('method'), channel = q.get('channel') ?? ''
    switch (q.get('action')) {
      case 'timeline': {
        may(a, 'read')
        return c.json({ result: 'ok', updated: mark(me, channel, method, q) }, 200, OPEN)
      }
      case 'channels': {
        may(a, 'channels')
        if (method === 'order') {
          store.orderChannels(me.id, every(q, 'channels').slice(0, MAX_IDS))
          return c.json({}, 200, OPEN)
        }
        if (method === 'delete') {
          if ([NOTIFICATIONS, PEOPLE, FEEDS].includes(channel)) throw wrong('This channel always stays.')
          if (!store.deleteChannel(me.id, channel)) throw noChannel()
          return c.json({}, 200, OPEN)
        }
        if (method) throw wrong('RSC does not know that method.')
        const name = q.get('name') ?? ''
        if ([NOTIFICATIONS, PEOPLE].includes(channel)) throw wrong('This channel keeps its name.')
        const made = q.has('channel') ? store.renameChannel(me.id, channel, name) : store.addChannel(me.id, name)
        if (!made) throw noChannel()
        return c.json({ uid: made.id, name: made.name }, 200, OPEN)
      }
      case 'follow': case 'unfollow': {
        may(a, 'follow')
        const id = channelIn(me, q), url = (q.get('url') ?? '').trim()
        if (!url || url.length > 2048) throw wrong('An address is missing.')
        if (q.get('action') === 'unfollow') {
          await unfollow(me, id, url)
          return c.json({}, 200, OPEN)
        }
        return limited(c, limit, async () => c.json(await follow(me, id, url, method === 'update'), 200, OPEN))
      }
      case 'search':
        may(a, 'read')
        may(a, 'follow')
        return limited(c, limit, async () => c.json(await search(me, q), 200, OPEN))
      default: throw no(q.get('action'))
    }
  }))

  // Answers how many were named, or became unread.
  function mark(me: User, channel: string, method: string | null, q: URLSearchParams): number {
    if (method !== 'mark_read' && method !== 'mark_unread') throw wrong(method === 'remove' ? 'RSC cannot take a single post out of a channel.' : 'RSC does not know that method.')
    const ids = every(q, 'entry').filter(Boolean), down = q.get('last_read_entry')
    if (ids.length > MAX_IDS) throw wrong(`At most ${MAX_IDS} entries at once.`)
    if (!ids.length && !(down && method === 'mark_read')) throw wrong('Which entry?')
    if (channel === NOTIFICATIONS) {
      if (method === 'mark_unread') throw wrong('What was seen in For you stays seen.')
      const arrived = [...ids, ...(down ? [down] : [])].map((id) => placed(id, 2)![0]).sort().at(-1)!
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(arrived)) throw wrong('RSC did not give that entry.')
      store.markForYouSeen({ userId: me.id, asOf: arrived, now: new Date().toISOString() })
      return ids.length || 1
    }
    if (!store.hasChannel(me.id, channel)) throw noChannel()
    if (method === 'mark_unread') return store.markUnread(me.id, ids)
    if (ids.length) store.markRead(me.id, ids)
    if (down) store.markReadFrom(me.id, channel, down)
    return ids.length || 1
  }
}
