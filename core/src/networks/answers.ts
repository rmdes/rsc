// Reads what came back to a copy: likes, shares and answers, in public and without a key (spec
// 2026-12-30-other-networks §6). Nothing is stored here, and all of it is strangers' data.
import { setImmediate as breathe } from 'node:timers/promises'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { MAX_NAME, seen, short } from '../domain/profile.ts'
import { pictureAddress, webUrl } from '../webmentions/rules.ts'
import { POSTS, PUBLIC } from './bluesky.ts'
import { domainOf, fields, idOf } from './mastodon.ts'
import { createAsk, type RequestDeps } from './request.ts'
import type { Network } from './types.ts'

export const MAX_ANSWERS = 200
// So many are read, since those of blocked people do not count.
export const MAX_READ = 1000
const MAX_NAMES = 100
const MAX_TEXT = 20_000

export interface CopyThere { network: Network; server: string; accountId: string; remoteId: string }
// person: the DID on Bluesky, "name@server" in lower case on Mastodon.
// picture: an https address there.
export interface Person { person: string; name: string; handle: string; profile: string; picture?: string | null }
// parentId: the id there of what it answers, which may be the copy.
export interface NetworkAnswer extends Person { id: string; parentId: string | null; text: string; url: string; publishedAt: string }
// notTaken: ids of what is there but not for us to show.
export interface Thread { likes: number; shares: number; answers: NetworkAnswer[]; notTaken: string[] }
// Null: no usable answer from the network, which says nothing about what is there.
export interface AnswerReader {
  thread(copy: CopyThere): Promise<Thread | null>
  one(copy: CopyThere, id: string): Promise<NetworkAnswer | 'gone' | 'not taken' | null>
  people(copy: CopyThere, kind: 'like' | 'share'): Promise<Person[] | null>
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const count = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0)
const text = (lines: string): string => lines.split('\n').map(seen).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT)
const htmlText = (html: string): string => html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').split('\n').map(plaintext).join('\n')
// Cut before the work on it: a server can send megabytes.
const words = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 5 * MAX_TEXT) : '')

// What is taken of a list of posts, and what is not. Without an id nothing can be said of it.
async function sort(copy: CopyThere, posts: Iterable<unknown>, read: (copy: CopyThere, post: unknown) => { id: string; answer: NetworkAnswer | null } | null): Promise<Pick<Thread, 'answers' | 'notTaken'>> {
  const answers: NetworkAnswer[] = [], notTaken: string[] = []
  for (const post of posts) {
    const got = read(copy, post)
    if (got?.answer) answers.push(got.answer)
    else if (got) notTaken.push(got.id)
    if (answers.length === MAX_READ) break
    await breathe() // a long list must not hold up the site
  }
  return { answers, notTaken }
}

// Bluesky has each picture in two sizes: 1000 and 128 pixels.
const LARGE = 'https://cdn.bsky.app/img/avatar/', SMALL = 'https://cdn.bsky.app/img/avatar_thumbnail/'

const NONE: Thread = { likes: 0, shares: 0, answers: [], notTaken: [] }

export function createAnswers({ now = Date.now, ...deps }: RequestDeps & { now?: () => number } = {}): Record<Exclude<Network, 'site'>, AnswerReader> {
  const ask = createAsk(deps)

  // Nobody's clock is trusted: nothing is from the future.
  function time(...said: unknown[]): string {
    const times = said.map((v) => (typeof v === 'string' ? Date.parse(v) : NaN)).filter((t) => t >= 0)
    return new Date(Math.min(now(), ...times)).toISOString()
  }

  async function get(url: string, isGone: (status: number, error: unknown) => boolean): Promise<{ body: unknown } | 'gone' | null> {
    const got = await ask(url).catch(() => null)
    if (got?.status === 200) return { body: got.body }
    return got && isGone(got.status, fields(got.body).error) ? 'gone' : null
  }

  // ---- Mastodon ----

  // A page of some other server at this address, now, is no word from Mastodon.
  const status = (copy: CopyThere, path: string) =>
    get(`${copy.server}/api/v1/statuses/${path}`, (code, error) => (code === 404 || code === 410) && typeof error === 'string')

  // Asked once for each server. Null: not known now, and a name is never guessed: blocks go by it.
  const domains = new Map<string, string>()
  async function domainAt({ server }: CopyThere): Promise<string | null> {
    let domain = domains.get(server)
    if (domain === undefined) {
      const got = await get(`${server}/api/v2/instance`, (code) => code >= 400 && code < 500 && code !== 429)
      if (!got) return null
      domains.set(server, domain = domainOf(server, got === 'gone' ? null : got.body))
    }
    return domain
  }

  function onMastodon(copy: CopyThere, domain: string, account: unknown): Person | null {
    const { id, acct, display_name, url, uri, avatar_static, avatar } = fields(account)
    const profile = webUrl(url) ?? webUrl(uri)
    if (id === copy.accountId || !profile || typeof acct !== 'string' || acct.length > 500 || !/^[\p{L}\p{N}_.-]+(@[\p{L}\p{N}_.:-]+)?$/u.test(acct)) return null
    const handle = acct.includes('@') ? acct : `${acct}@${domain}`
    return { person: handle.toLowerCase(), name: short(words(display_name), MAX_NAME) ?? acct, handle, profile: profile.href, picture: pictureAddress(avatar_static) ?? pictureAddress(avatar) } // the one that does not move
  }

  const statusOf = (domain: string) => (copy: CopyThere, post: unknown): { id: string; answer: NetworkAnswer | null } | null => {
    const s = fields(post), id = idOf(s.id), who = onMastodon(copy, domain, s.account), url = webUrl(s.url) ?? webUrl(s.uri)
    if (id === null) return null
    if (!who || !url || (s.visibility !== 'public' && s.visibility !== 'unlisted')) return { id, answer: null }
    // The warning is part of what the person wrote.
    const said = text(`${words(s.spoiler_text)}\n\n${htmlText(words(s.content))}`)
    return { id, answer: { id, parentId: idOf(s.in_reply_to_id), ...who, text: said, url: url.href, publishedAt: time(s.created_at) } }
  }

  const mastodon: AnswerReader = {
    async thread(copy) {
      const got = await status(copy, copy.remoteId)
      if (got === 'gone') return NONE
      const { id, favourites_count, reblogs_count } = fields(got?.body)
      const below = id === copy.remoteId ? await status(copy, `${copy.remoteId}/context`) : null
      if (!below || below === 'gone') return null
      const { descendants } = fields(below.body), domain = await domainAt(copy)
      if (!Array.isArray(descendants) || domain === null) return null
      return { likes: count(favourites_count), shares: count(reblogs_count), ...(await sort(copy, descendants, statusOf(domain))) }
    },
    async one(copy, id) {
      const got = await status(copy, id)
      if (!got || got === 'gone') return got
      const domain = await domainAt(copy), read = domain === null ? null : statusOf(domain)(copy, got.body)
      return read?.id === id ? read.answer ?? 'not taken' : null
    },
    async people(copy, kind) {
      const got = await status(copy, `${copy.remoteId}/${kind === 'like' ? 'favourited_by' : 'reblogged_by'}?limit=80`) // the most it gives at once
      const domain = await domainAt(copy)
      if (!got || got === 'gone' || !Array.isArray(got.body) || domain === null) return null
      return got.body.map((a) => onMastodon(copy, domain, a)).filter((p) => p !== null).slice(0, MAX_NAMES)
    },
  }

  // ---- Bluesky ----

  const xrpc = (method: string, params: Record<string, string>) =>
    get(`${PUBLIC}/xrpc/app.bsky.feed.${method}?${new URLSearchParams(params)}`, (code, error) => code === 400 && error === 'NotFound')

  function onBluesky(copy: CopyThere, actor: unknown): Person | null {
    const { did, handle, displayName, labels, avatar } = fields(actor)
    if (did === copy.accountId || typeof did !== 'string' || !/^did:[a-z]+:[\w.:%-]{1,200}$/.test(did)) return null
    if (list(labels).some((l) => fields(l).val === '!no-unauthenticated')) return null
    const known = typeof handle === 'string' && handle.length <= 253 && /^[a-z0-9.-]+$/i.test(handle) && handle !== 'handle.invalid' ? handle : did
    return { person: did, name: short(words(displayName), MAX_NAME) ?? known, handle: known, profile: `https://bsky.app/profile/${did}`, picture: pictureAddress(avatar)?.replace(LARGE, SMALL) ?? null }
  }

  const keyIn = (uri: unknown): string[] => (typeof uri === 'string' && new RegExp(`^at://([^/]{1,250})/${POSTS}/([\\w.~:-]{1,512})$`).exec(uri)) || []

  function postOf(copy: CopyThere, post: unknown): { id: string; answer: NetworkAnswer | null } | null {
    const p = fields(post), record = fields(p.record), [id, did, key] = keyIn(p.uri), who = onBluesky(copy, p.author)
    if (!id) return null
    if (who?.person !== did) return { id, answer: null }
    const [parentId = null] = keyIn(fields(fields(record.reply).parent).uri)
    return { id, answer: { id, parentId, ...who, text: text(words(record.text)), url: `https://bsky.app/profile/${did}/post/${key}`, publishedAt: time(record.createdAt, p.indexedAt) } }
  }

  // Level by level, so that one long exchange does not take the place of the other answers.
  function* below(top: unknown): Generator<unknown> {
    let level = [top]
    while (level.length) {
      level = level.flatMap((t) => list(fields(t).replies))
      for (const t of level) yield fields(t).post
    }
  }

  const bluesky: AnswerReader = {
    async thread(copy) {
      const got = await xrpc('getPostThread', { uri: copy.remoteId, depth: '1000', parentHeight: '0' })
      if (got === 'gone') return NONE
      const { thread } = fields(got?.body), post = fields(fields(thread).post)
      return post.uri === copy.remoteId ? { likes: count(post.likeCount), shares: count(post.repostCount), ...(await sort(copy, below(thread), postOf)) } : null
    },
    async one(copy, id) {
      const got = await xrpc('getPostThread', { uri: id, depth: '0', parentHeight: '0' })
      if (!got || got === 'gone') return got
      const read = postOf(copy, fields(fields(got.body).thread).post)
      return read?.id === id ? read.answer ?? 'not taken' : null
    },
    async people(copy, kind) {
      const got = await xrpc(kind === 'like' ? 'getLikes' : 'getRepostedBy', { uri: copy.remoteId, limit: String(MAX_NAMES) })
      if (!got || got === 'gone') return null
      const { likes, repostedBy } = fields(got.body), actors = kind === 'like' ? likes : repostedBy
      if (!Array.isArray(actors)) return null
      return actors.map((a) => onBluesky(copy, kind === 'like' ? fields(a).actor : a)).filter((p) => p !== null).slice(0, MAX_NAMES)
    },
  }

  return { mastodon, bluesky }
}
