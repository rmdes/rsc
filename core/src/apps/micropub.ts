// Posting from apps (https://www.w3.org/TR/micropub/). What an app says becomes the same Entry that RSC's own forms
// make, so approval, limits, names, webmentions and pictures follow the same rules. Core gets these requests directly
// (Caddyfile, cloudron/nginx.conf): there is no cookie, only the app's key.
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { StatusCode } from 'hono/utils/http-status'
import { splitTags, tagKey, tagOf } from '@rsc/render/src/hashtags.ts'
import { titleOf } from '../api/app.ts'
import type { createPictureStore } from '../api/picture-routes.ts'
import type { PhotoAnswer } from '../cards/photo.ts'
import { fixedWindow } from '../fixed-window.ts'
import { decodeCursor } from '../domain/cursor.ts'
import { eventInput, rsvpOf, type EventDto } from '../domain/event.ts'
import { DomainError, type Post, type User } from '../domain/types.ts'
import type { Found } from '../domain/page-lookup.ts'
import type { Entry, Service } from '../domain/service.ts'
import type { Act } from '../logical/local.ts'
import { withTags } from '../logical/tags.ts'
import type { LogicalReader } from '../logical/store.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import type { createPostCopies } from '../networks/routes.ts'
import type { Network } from '../networks/types.ts'
import { readPictureLimits, type PictureRef } from '../storage/pictures-sqlite.ts'
import { webUrl } from '../webmentions/rules.ts'
import { markdownOf } from './markdown.ts'
import { deviceKey, sessionOf, type App, type Apps, type Right } from './store.ts'

const MAX_TEXT = 100_000
const MAX_JSON = 1024 * 1024
const LISTED = 20
const MAX_FIELDS = 1000 // far more than a post has; Node reads a form of many empty fields for seconds
const CLOCKS_MS = 5 * 60_000 // two clocks may differ

// Every value as a list, as in microformats.
type Props = Record<string, unknown[]>
class Refused extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429
  code: string
  constructor(status: Refused['status'], code: string, why: string) {
    super(why)
    this.status = status
    this.code = code
  }
}
const wrong = (why: string): Refused => new Refused(400, 'invalid_request', why)

const NETWORK_NAMES: Record<Network, string> = { site: '', mastodon: 'Mastodon', bluesky: 'Bluesky' }
const DOES: [string, Act['does']][] = [['like-of', 'like'], ['repost-of', 'repost'], ['bookmark-of', 'bookmark'], ['quotation-of', 'quote']]
// What RSC knows, for apps that ask. The names are those of its own window (web/src/lib/post-types.ts).
const POST_TYPES = [
  { type: 'note', name: 'Note', properties: ['content', 'photo', 'category', 'mp-syndicate-to'] },
  { type: 'article', name: 'Article', properties: ['name', 'content', 'photo', 'category', 'mp-syndicate-to'] },
  { type: 'photo', name: 'Photo', properties: ['photo', 'content', 'category', 'mp-syndicate-to'] },
  { type: 'reply', name: 'Reply', properties: ['in-reply-to', 'content', 'photo', 'category', 'mp-syndicate-to'] },
  { type: 'event', name: 'Event', properties: ['name', 'start', 'end', 'location', 'content', 'photo', 'category', 'mp-syndicate-to'] },
  { type: 'rsvp', name: 'RSVP', properties: ['in-reply-to', 'rsvp', 'content', 'category', 'mp-syndicate-to'] },
  { type: 'quote', name: 'Quote', properties: ['quotation-of', 'content', 'photo', 'category', 'mp-syndicate-to'] },
  { type: 'repost', name: 'Repost', properties: ['repost-of', 'content', 'category', 'mp-syndicate-to'] },
  { type: 'like', name: 'Like', properties: ['like-of', 'content', 'category', 'mp-syndicate-to'] },
  { type: 'bookmark', name: 'Bookmark', properties: ['bookmark-of', 'content', 'category', 'mp-syndicate-to'] },
]

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const listed = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])
const tooLong = (): Refused => new Refused(413, 'invalid_request', 'That is too long: at most 100,000 characters.')
// The text of a value: markdown as it stands, HTML as markdown. RSC's posts are markdown, and foreign HTML would not survive.
function textOf(v: unknown): string {
  if (typeof v === 'string') return v
  if (!isObject(v)) return ''
  if (typeof v.html !== 'string') return typeof v.value === 'string' ? v.value : ''
  if (v.html.length > MAX_TEXT) throw tooLong()
  return markdownOf(v.html, MAX_TEXT)
}
// An address, also of a whole h-cite.
function addressOf(v: unknown): string | null {
  const url = isObject(v) ? (isObject(v.properties) ? listed(v.properties.url)[0] : v.value) : v
  return typeof url === 'string' && webUrl(url) ? url : null
}

// a=1&b[]=2&b[]=3, as forms say it.
function fromForm(pairs: Iterable<[string, string | File]>): { props: Props; files: File[]; rest: Record<string, string> } {
  const props: Props = Object.create(null), files: File[] = [], rest: Record<string, string> = Object.create(null)
  for (const [key, value] of pairs) {
    const name = key.replace(/\[\]$/, '')
    if (typeof value !== 'string') {
      if (name === 'photo' || name === 'file') files.push(value)
      // Not ignored: the words alone would look as if the film had come along.
      else if ((name === 'video' || name === 'audio') && value.size) throw wrong('RSC keeps no video or sound files. Send the address of one.')
    } else if (['h', 'action', 'url', 'access_token'].includes(name)) rest[name] = value
    else (props[name] ??= []).push(value)
  }
  return { props, files, rest }
}

export function mountMicropub(app: Hono, { service, publicUrl, apps, limit, copies, pictures, lookUp, fetchPicture, store }: {
  service: Service
  publicUrl: string
  apps: Apps
  limit: MiddlewareHandler
  copies: ReturnType<typeof createPostCopies>
  pictures: ReturnType<typeof createPictureStore>
  lookUp: (user: { id: string }, typed: string) => Promise<Found>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  store: Pick<LogicalReader, 'snapshot'> & { tagsOfMember(userId: string): string[] }
}): void {
  const fetches = fixedWindow(60 * 60_000, 40) // photos from elsewhere, for each member; as uploads (picture-routes.ts)
  const OPEN = { 'cache-control': 'no-store' }
  const say = (c: Context, status: StatusCode, code: string, why: string) => {
    c.status(status)
    if (status === 401) c.header('www-authenticate', 'Bearer')
    return c.json({ error: code, error_description: why }, undefined, OPEN)
  }
  const refusal = (c: Context, err: unknown): Response => {
    if (err instanceof Refused) return say(c, err.status, err.code, err.message)
    if (err instanceof DomainError) return say(c, 400, 'invalid_request', err.message)
    throw err
  }
  const answers = (work: (c: Context) => Promise<Response>) => (c: Context): Promise<Response> => work(c).catch((err) => refusal(c, err))

  // Whose app it is. The key stands in the header or, in a form, in the body, never in the address.
  async function enter(c: Context, inBody?: string): Promise<{ app: App; me: User }> {
    const header = /^Bearer +(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
    if (header && inBody) throw wrong('Send the key once: in the header or in the form.')
    const key = header ?? inBody
    if (!key) throw new Refused(401, 'unauthorized', 'An access token is needed.')
    const found = apps.byKey(key), me = found ? await service.getUser(found.memberId) : undefined
    if (!found || !me) throw new Refused(401, 'invalid_token', 'RSC does not know this access token. The app may have been removed there.')
    if (!service.people.isVisible(me.id)) throw new Refused(403, 'forbidden', 'This account may not post.')
    c.set('coreUser', me)
    c.set('sessionIsAnonymous', false)
    c.set('sessionId', sessionOf(found.id))
    if (found.networks) c.set('appDevice', deviceKey(key))
    return { app: found, me }
  }
  // Much is read only from those whose key was good. A key inside the form is known too late for that.
  const formOf = (c: Context): Promise<FormData> => c.req.formData().catch(() => { throw wrong('That form cannot be read.') })
  const fieldsOf = (text: string): URLSearchParams => {
    if (text.split('&', MAX_FIELDS + 1).length > MAX_FIELDS) throw wrong('That form has too many fields.')
    return new URLSearchParams(text)
  }
  const small = bodyLimit({ maxSize: MAX_JSON, onError: (c) => say(c, 413, 'invalid_request', 'That is too much. Pictures need the key in the header.') })
  const door: MiddlewareHandler = async (c, next) => {
    const keyed = c.req.header('authorization') !== undefined
    try {
      if (keyed) await enter(c)
    } catch (err) {
      return refusal(c, err)
    }
    if (!keyed || !/^multipart\/form-data\b/i.test(c.req.header('content-type') ?? '')) return small(c, next)
    let res: Response | void = undefined
    return (await pictures.oneOfFew(c, async () => { res = await pictures.upTo(c, next) })) ?? res
  }
  const need = (a: App, right: Right): void => {
    if (!a.rights.includes(right)) throw new Refused(401, 'insufficient_scope', // not 403, says the standard: the app can ask for more
      `You did not allow this app to ${{ create: 'post', update: 'change posts', delete: 'delete posts', media: 'add pictures' }[right]}.`)
  }

  const ownId = (url: unknown): string | null => {
    const u = webUrl(url)
    return u && u.origin === new URL(publicUrl).origin ? /^\/post\/([\w-]{1,64})\/?$/.exec(u.pathname)?.[1] ?? null : null
  }
  async function ownPost(me: User, url: unknown): Promise<Post> {
    const id = ownId(url), post = id ? await service.getPost(id) : undefined
    if (post?.source !== 'local' || post.authorId !== me.id) throw new Refused(400, 'invalid_request', 'There is no such post of yours on RSC.')
    return post
  }
  const itemOf = (id: string): LogicalItemDto | undefined => store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const picturePrefix = `${publicUrl}/pictures/`
  const pictureUrl = (id: string): string => `${picturePrefix}${id}.jpg`

  async function stored(me: User, bytes: Buffer): Promise<string> {
    const got = await pictures.store(me.id, bytes)
    if ('error' in got) throw new Refused(got.status, 'invalid_request', `${got.error[0].toUpperCase()}${got.error.slice(1)}.`)
    return got.id
  }

  // Pictures that stand in the text, as in a visual editor (the standard, 4.1.4): an upload that no post has yet becomes a picture of this
  // one, or nobody could see it. All others stay where they are.
  const IMAGE = `!\\[((?:\\\\.|[^\\[\\]\\\\])*)\\]\\(<?${picturePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\w-]{1,64})\\.jpg>?(?:\\s+"[^"\\n]*")?\\s*\\)`
  const IMAGES = new RegExp(`\\[${IMAGE}\\]\\([^()\\s]*\\)|${IMAGE}`, 'g')
  function uploadsIn(me: User, text: string): { text: string; uploads: { value: string; alt: string }[] } {
    const named = [...text.matchAll(IMAGES)].map((m) => m[2] ?? m[4])
    const free = named.length ? service.pictures.freeOf(named, me.id) : null
    if (!free?.size) return { text, uploads: [] }
    const found = new Map<string, string>()
    const left = text.replace(IMAGES, (whole, alt1?: string, id1?: string, alt2?: string, id2?: string) => {
      const id = id1 ?? id2!
      if (!free.has(id)) return whole
      if (!found.has(id)) found.set(id, (alt1 ?? alt2 ?? '').replace(/\\(.)/g, '$1'))
      return ''
    })
    return { text: left.replace(/\n{3,}/g, '\n\n').trim(), uploads: [...found].map(([id, alt]) => ({ value: pictureUrl(id), alt })) }
  }

  // The pictures of a post: those RSC has by its own address, others are fetched and drawn anew. had: of the post that is changed.
  async function photos(me: User, values: unknown[], files: File[], alts: unknown[], had: PictureRef[] = []): Promise<PictureRef[]> {
    const { perPost } = await readPictureLimits((k) => service.getSetting(k))
    if (values.length + files.length > Math.max(perPost, had.length)) throw wrong(perPost ? `At most ${perPost} pictures in one post.` : 'Pictures are off on this site.')
    const refs: PictureRef[] = []
    const alt = (v: unknown): string => {
      const said = isObject(v) && typeof v.alt === 'string' ? v.alt : alts[refs.length]
      return (typeof said === 'string' ? said : '').replace(/\s+/g, ' ').trim().slice(0, 1000)
    }
    for (const v of values) {
      const url = addressOf(v)
      if (!url) throw wrong('A photo needs an address.')
      let id = url.startsWith(picturePrefix) ? url.slice(picturePrefix.length).replace(/\.jpg$/, '') : null
      if (id === null) {
        if (!fetches.take(me.id)) throw new Refused(429, 'invalid_request', 'Too many pictures; try again in an hour.')
        const got = await fetchPicture(url)
        if ('why' in got) throw wrong(`A photo could not be fetched: ${got.why}.`)
        id = await stored(me, got.ok)
      }
      refs.push({ id, alt: alt(v) || had.find((h) => h.id === id)?.alt || '' })
    }
    for (const f of files) {
      const id = await stored(me, Buffer.from(await f.arrayBuffer()))
      refs.push({ id, alt: alt(null) })
    }
    if (new Set(refs.map((r) => r.id)).size !== refs.length) throw wrong('A picture stands there twice.')
    return refs
  }

  // What RSC would show to everybody although the author wants something else.
  function deceives(type: unknown, props: Props): void {
    const one = (name: string): unknown => props[name]?.[0]
    if (one('post-status') !== undefined && one('post-status') !== 'published') throw wrong('RSC keeps no drafts: it would publish this at once.')
    if (typeof one('published') === 'string' && Date.parse(one('published') as string) > Date.now() + CLOCKS_MS) throw wrong('RSC keeps no posts for later: it would publish this at once.')
    if (one('visibility') !== undefined && one('visibility') !== 'public') throw wrong('Posts on RSC are public.')
    if (type !== undefined && type !== 'h-entry' && type !== 'h-event') throw wrong('RSC takes posts (h-entry) and events (h-event).')
  }

  // One of the addresses: a post here by its id, a page elsewhere with the card RSC makes of it.
  async function about(me: User, value: unknown): Promise<Exclude<Found, { kind: 'refused' }>> {
    const url = addressOf(value)
    if (!url) throw wrong('That is not a web address.')
    const found = await lookUp(me, url)
    if (found.kind === 'refused') throw wrong(found.why)
    return found
  }

  // Said in Micropub's words, or as they were stored here.
  function eventOf(start: unknown, end: unknown, location: unknown): EventDto {
    const event = eventInput({ start, end, place: location })
    if (typeof event === 'string') throw wrong(event === 'start' ? 'An event needs its start, as 2027-01-23 or 2027-01-23T10:00+01:00.' : event === 'end' ? 'The end is no date, or is before the start.' : 'The location needs a name.')
    return event
  }

  async function entryOf(me: User, type: unknown, props: Props, files: File[]): Promise<Entry> {
    const { text: written, uploads: inText } = uploadsIn(me, textOf(props.content?.[0]) || textOf(props.summary?.[0])), named = textOf(props.name?.[0])
    // What cannot be shown here is still there for whoever reads: a sound or a film as a link.
    const media = [...(props.audio ?? []), ...(props.video ?? [])].flatMap((v) => addressOf(v) ?? [])
    const acts = DOES.filter(([name]) => props[name]?.length), goes = props.rsvp?.length ? rsvpOf(props.rsvp[0]) : undefined
    const isEvent = type === 'h-event' || props['post-type']?.[0] === 'event'
    if (isEvent && (acts.length || goes !== undefined || props['in-reply-to']?.length)) throw wrong('An event is about no other page.')
    if (goes === null) throw wrong('An RSVP is yes, no, maybe or interested.')
    if (goes && (acts.length || !props['in-reply-to']?.length)) throw wrong('An RSVP needs the address of its event, as in-reply-to.')
    if (goes) acts.push(['in-reply-to', 'rsvp'])
    if (!goes && acts.length + (props['in-reply-to']?.length ? 1 : 0) > 1 && !(acts.length === 1 && acts[0][1] === 'quote')) throw wrong('A post is about one page: a reply, a like, a repost, a bookmark or a quote.')
    // Last, when nothing else is wrong: it fetches and stores.
    const sent = props.photo ?? [], uploads = inText.filter((u) => !sent.some((v) => addressOf(v) === u.value))
    const refs = () => photos(me, [...sent, ...uploads], files, [...(props['mp-photo-alt'] ?? []).slice(0, sent.length), ...uploads.map((u) => u.alt), ...(props['mp-photo-alt'] ?? []).slice(sent.length)])
    const pictured = Boolean(sent.length || uploads.length || files.length)
    const [act] = acts
    const alone = !act && !props['in-reply-to']?.length
    // An app may name every post. Only a post of one's own with a text has a title here; elsewhere it is mostly the title of the page.
    const title = alone && (written.trim() || isEvent) ? titleOf(named) ?? undefined : undefined
    const content = withTags([written.trim() || (alone && !isEvent ? named.trim() : ''), ...media].filter(Boolean).join('\n\n'), props.category ?? [])
    if (content.length > MAX_TEXT) throw tooLong()
    if (isEvent) {
      if (title === undefined) throw wrong('An event needs a name.')
      const event = eventOf(props.start, props.end, props.location)
      return { content, title, event, pictures: await refs() }
    }
    if (act) {
      const [name, does] = act
      if (does === 'quote' ? !content : false) throw wrong('A quote needs words.')
      if (does !== 'quote' && pictured) throw wrong('A like, repost, bookmark or RSVP has no pictures.')
      const found = await about(me, props[name][0])
      const url = found.kind === 'post' ? service.aboutOf(found.id) : found.kind === 'card' ? found.card.url : found.url
      if (url === null) throw wrong('That post has no address of its own.')
      return { content, pictures: await refs(), does: { does, about: url, ...(goes && { answer: goes }) } }
    }
    if (!content && !pictured) throw wrong('There is nothing in this post.')
    if (alone) return { content, title, pictures: await refs() }
    if (!content) throw wrong('A reply needs words.')
    const found = await about(me, props['in-reply-to'][0])
    if (found.kind === 'post') {
      const post = await service.resolveReplyTarget(found.id)
      if (!post) throw wrong('That post is no longer here.')
      return { content, pictures: await refs(), inReplyTo: { post } }
    }
    return { content, pictures: await refs(), inReplyTo: { page: found.kind === 'card' ? { url: found.card.url, cardId: found.card.id } : { url: found.url, cardId: null } } }
  }

  async function create(c: Context, me: User, type: unknown, props: Props, files: File[]): Promise<Response> {
    const entry = await entryOf(me, type, props, files), result = await service.submitPost(me, entry)
    if (result.kind === 'had') {
      if (result.changed) copies.edited(c, result.id)
      return at(c, 201, result.id) // it stands there as the app wants it, and a create knows no other success
    }
    if (result.kind !== 'published') throw result.kind === 'unknown' ? wrong('That post is no longer here.') : new Refused(403, 'forbidden', 'This account may not post.')
    const to = new Set(listed(props['mp-syndicate-to']))
    // Mastodon and Bluesky get no likes, reposts and bookmarks, as from RSC itself.
    const wanted = copies.targets(c).map((l) => l.network).filter((n) => to.has(n) && (n === 'site' || !entry.does || entry.does.does === 'quote'))
    if (result.gotWords) copies.edited(c, result.post.id)
    copies.fromApp(c, result.post.id, wanted)
    return at(c, 201, result.post.id)
  }
  const at = (c: Context, status: 201, id: string): Response => {
    c.header('location', `${publicUrl}/post/${id}`)
    return c.body(null, status)
  }

  const WHEN = ['start', 'end', 'location']
  const KNOWN = ['content', 'name', 'photo', 'category', ...WHEN]
  async function update(c: Context, me: User, body: Record<string, unknown>): Promise<Response> {
    const post = await ownPost(me, body.url), item = itemOf(post.id)
    if (!item) throw wrong('There is no such post of yours on RSC.')
    if (service.bareAct(post.id)) throw wrong('A like, repost, bookmark or RSVP without words cannot be changed. Delete it, and make a new one.')
    const [replace, add] = [body.replace ?? {}, body.add ?? {}], remove = body.delete ?? {}
    if (!isObject(replace) || !isObject(add) || !(isObject(remove) || Array.isArray(remove))) throw wrong('replace, add and delete are lists of properties.')
    for (const [name, v] of [...Object.entries(replace), ...Object.entries(add)]) if (!Array.isArray(v)) throw wrong(`${name} must be a list.`)
    const removes = Array.isArray(remove) ? remove.filter((n) => typeof n === 'string') : Object.keys(remove)
    const names = [...Object.keys(replace), ...Object.keys(add), ...removes]
    if (!names.length) throw wrong('Say what to change, in JSON: replace, add or delete.')
    deceives(undefined, { ...(replace as Props), ...(add as Props) })
    if (replace.rsvp !== undefined || add.rsvp !== undefined) throw wrong('To change an answer, send the RSVP again.')
    if (removes.includes('name') || (replace.name !== undefined && !titleOf(textOf(listed(replace.name)[0])))) throw wrong('An article keeps a title.')
    const had = service.pictures.ofPost(post.id), list = had.map((h) => ({ value: pictureUrl(h.id), alt: h.alt }) as unknown)
    const now = store.snapshot((tx) => tx.editableText({ postId: post.id, authorId: me.id, publicUrl, now: new Date().toISOString() })) ?? post.content
    // The tags at the end are its categories: who changes only the words keeps them.
    const { body: words, tags } = splitTags(now)
    let content = replace.content !== undefined ? textOf(listed(replace.content)[0]) : removes.includes('content') && (Array.isArray(remove) || listed(remove.content).map(textOf).some((t) => t === now || t === words)) ? '' : words
    if (add.content !== undefined) content = [content, ...listed(add.content).map(textOf)].filter(Boolean).join('\n\n')
    const gone = removes.includes('category') ? (Array.isArray(remove) ? tags : listed(remove.category).flatMap((t) => tagOf(t) ?? [])).map(tagKey) : []
    const said = ['content', 'category'].some((n) => replace[n] !== undefined || add[n] !== undefined || removes.includes(n))
    content = !said ? now : withTags(content, [...(replace.category !== undefined ? listed(replace.category) : tags.filter((t) => !gone.includes(tagKey(t)))), ...listed(add.category)])
    let wanted = replace.photo !== undefined ? listed(replace.photo) : list
    if (removes.includes('photo')) {
      const which = Array.isArray(remove) ? null : listed(remove.photo).map(addressOf)
      wanted = which ? wanted.filter((v) => !which.includes(addressOf(v))) : []
    }
    wanted = [...wanted, ...listed(add.photo)]
    if (!names.some((n) => KNOWN.includes(n))) {
      // Commands, and what is so already (see deceives), change nothing. Anything else was meant to.
      const not = names.find((n) => !n.startsWith('mp-') && !(['post-status', 'visibility'].includes(n) && !removes.includes(n)))
      if (not) throw wrong(`RSC cannot change "${not.slice(0, 60)}".`)
      return c.body(null, 204)
    }
    const inText = replace.content !== undefined || add.content !== undefined ? uploadsIn(me, content) : null
    if (inText) {
      content = inText.text
      wanted = [...wanted, ...inText.uploads.filter((u) => !wanted.some((v) => addressOf(v) === u.value))]
    }
    if (content.length > MAX_TEXT) throw tooLong()
    const refs = replace.photo !== undefined || add.photo !== undefined || removes.includes('photo') || inText?.uploads.length ? await photos(me, wanted, [], [], had) : undefined
    const title = replace.name === undefined && add.name === undefined ? undefined : titleOf(textOf(listed(replace.name ?? add.name)[0])) ?? undefined
    if (title !== undefined && post.title === null) throw wrong('Only an article has a title.')
    let event: EventDto | undefined
    if (WHEN.some((n) => replace[n] !== undefined || add[n] !== undefined || removes.includes(n))) {
      if (!item.event) throw wrong('Only an event has a date and a place.')
      const [start, end, place] = WHEN.map((n) => replace[n] ?? add[n] ?? (removes.includes(n) ? undefined : item.event![n === 'location' ? 'place' : n as 'start' | 'end']))
      event = eventOf(start, end, place)
    }
    const entry = await service.editLocalPost(post, content.trim(), me, refs, title, event)
    if ('error' in entry) throw wrong('There is no such post of yours on RSC.')
    copies.edited(c, post.id)
    return c.body(null, 204)
  }

  async function remove(c: Context, me: User, url: unknown): Promise<Response> {
    const post = await ownPost(me, url)
    await copies.removed(c, post.id)
    const result = await service.deletePost(post.id, { kind: 'author' })
    if ('error' in result) throw wrong('There is no such post of yours on RSC.')
    return c.body(null, 204)
  }

  app.post('/micropub', door, answers(async (c) => {
    const type = c.req.header('content-type') ?? ''
    if (/^application\/json\b/i.test(type)) {
      const { app: a, me } = await enter(c)
      const body: unknown = await c.req.json().catch(() => null)
      if (!isObject(body)) throw wrong('That is not the JSON of Micropub.')
      return act(c, a, me, body, () => {
        const props = isObject(body.properties) ? body.properties : {}
        for (const [name, v] of Object.entries(props)) if (!Array.isArray(v)) throw wrong(`${name} must be a list.`)
        return { type: listed(body.type)[0], props: Object.assign(Object.create(null), props) as Props, files: [] }
      })
    }
    if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(type)) throw wrong('Send JSON or a form.')
    // The key may stand in the form, so it has to be read first.
    const { props, files, rest } = /^multipart/i.test(type) ? fromForm((await formOf(c)) as unknown as Iterable<[string, string | File]>) : fromForm(fieldsOf(await c.req.text()))
    const { app: a, me } = await enter(c, rest.access_token)
    return act(c, a, me, rest, () => ({ type: `h-${rest.h ?? 'entry'}`, props, files }))
  }))

  // The limit for posts holds for whoever posts: known only now.
  const limited = async (c: Context, work: () => Promise<Response>): Promise<Response> => {
    const res = await limit(c, async () => { c.res = await answers(work)(c) }) // an answer, not a throw: what is refused gives its place back
    return res ?? c.res
  }
  async function act(c: Context, a: App, me: User, body: Record<string, unknown>, read: () => { type: unknown; props: Props; files: File[] }): Promise<Response> {
    switch (body.action ?? 'create') {
      case 'create': {
        need(a, 'create')
        const { type, props, files } = read()
        deceives(type, props)
        if (files.length) need(a, 'media')
        return limited(c, () => create(c, me, type, props, files))
      }
      case 'update': need(a, 'update'); return limited(c, () => update(c, me, body))
      case 'delete': need(a, 'delete'); return remove(c, me, body.url)
      case 'undelete': throw wrong('RSC keeps nothing of a deleted post.')
      default: throw wrong('RSC does not know that action.')
    }
  }

  // ---- questions ----

  const typeOf = (item: LogicalItemDto): string => (item.event ? 'h-event' : 'h-entry')
  const mediaEndpoint = `${publicUrl}/micropub/media`
  function source(item: LogicalItemDto, only: string[], copiesOf: ReturnType<typeof copies.addresses>): Record<string, unknown[]> {
    const there = copiesOf.get(item.id)?.map((x) => x.url)
    const act = item.act && DOES.find(([, does]) => does === item.act!.does), photo = service.pictures.ofPost(item.id)
    const all: Record<string, unknown[]> = {
      url: [item.permalink], published: [item.publishedAt], ...(item.updatedAt && { updated: [item.updatedAt] }),
      ...(splitTags(item.content ?? '').body && { content: [splitTags(item.content ?? '').body] }), ...(item.tags.length && { category: item.tags.map((t) => t.name) }), ...(item.title && { name: [item.title] }), ...(there?.length && { syndication: there }),
      ...(act && item.act!.url && { [act[0]]: [item.act!.url] }), ...(item.act?.answer && { 'in-reply-to': [item.act.url], rsvp: [item.act.answer] }), ...(!item.act && item.replyAddress && { 'in-reply-to': [item.replyAddress] }),
      ...(item.event && { start: [item.event.start], ...(item.event.end && { end: [item.event.end] }), ...(item.event.place && { location: [item.event.place] }) }),
      ...(photo.length && { photo: photo.map((p) => (p.alt ? { value: pictureUrl(p.id), alt: p.alt } : pictureUrl(p.id))) }),
    }
    return only.length ? Object.fromEntries(only.filter((n) => Object.hasOwn(all, n)).map((n) => [n, all[n]])) : all
  }

  app.get('/micropub', answers(async (c) => {
    const { me } = await enter(c)
    const number = (most: number, usual: number): number => { const n = Number(c.req.query('limit') ?? usual); return Number.isInteger(n) && n > 0 ? Math.min(n, most) : usual }
    const targets = copies.targets(c).map((l) => ({ uid: l.network, name: l.network === 'site' ? l.address : NETWORK_NAMES[l.network], ...(l.ticked && { checked: true }) }))
    switch (c.req.query('q')) {
      case 'config': return c.json({ 'media-endpoint': mediaEndpoint, 'syndicate-to': targets, 'post-types': POST_TYPES, q: ['config', 'syndicate-to', 'post-types', 'source', 'category'] }, 200, OPEN)
      case 'syndicate-to': return c.json({ 'syndicate-to': targets }, 200, OPEN)
      case 'post-types': return c.json({ 'post-types': POST_TYPES }, 200, OPEN)
      case 'category': return c.json({ categories: store.tagsOfMember(me.id).slice(0, number(Infinity, Infinity)) }, 200, OPEN)
      case 'source': {
        const url = c.req.query('url'), only = [...(c.req.queries('properties[]') ?? []), ...(c.req.queries('properties') ?? [])]
        if (url !== undefined) {
          const item = itemOf((await ownPost(me, url)).id)
          if (!item) throw wrong('There is no such post of yours on RSC.')
          const properties = source(item, only, copies.addresses([item.id]))
          return c.json(only.length ? { properties } : { type: [typeOf(item)], properties }, 200, OPEN)
        }
        const after = c.req.query('after'), from = after ? decodeCursor(after)?.tuple : undefined
        if (after && from?.length !== 2) throw wrong('RSC did not give that "after".')
        const { timeline, nextCursor } = store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'local_author', account: { id: me.id, handle: me.handle, displayName: me.displayName } }, before: from ? { version: 1, timelineSortAt: from[0], logicalItemId: from[1] } : null, limit: number(50, LISTED), viewer: { localAccountId: null } }))
        const all = copies.addresses(timeline.map((i) => i.id))
        return c.json({ items: timeline.map((i) => ({ type: [typeOf(i)], properties: source(i, only, all) })), ...(nextCursor && { paging: { after: nextCursor } }) }, 200, OPEN)
      }
      default: throw wrong('RSC does not know that question.')
    }
  }))

  // One picture, for a post that comes after it.
  app.post('/micropub/media', door, answers(async (c) => {
    const { app: a, me } = await enter(c)
    need(a, 'media')
    const file = /^multipart\/form-data\b/i.test(c.req.header('content-type') ?? '') ? (await formOf(c)).get('file') : null
    if (!file || typeof file === 'string') throw wrong('Send the picture as "file" in a form.')
    const id = await stored(me, Buffer.from(await file.arrayBuffer()))
    c.header('location', pictureUrl(id))
    return c.json({ url: pictureUrl(id) }, 201)
  }))
  app.get('/micropub/media', answers(async (c) => {
    const { me } = await enter(c)
    if (c.req.query('q') !== 'source') throw wrong('RSC does not know that question.')
    return c.json({ items: service.pictures.ownPublic(me.id, 50).map((p) => ({ url: pictureUrl(p.id), published: p.createdAt, 'media-type': 'image/jpeg' })) }, 200, OPEN)
  }))
}
