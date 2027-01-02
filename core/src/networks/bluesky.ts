import { JoseKey, NodeOAuthClient, OAuthResponseError, requestLocalLock, type NodeSavedSession, type NodeSavedSessionStore, type NodeSavedState, type OAuthSession } from '@atproto/oauth-client-node'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createAsk, createSafeFetch, RequestError, type RequestDeps } from './request.ts'
import { copyText } from './text.ts'
import type { Link, NetworkClient, Outcome, Outgoing, Sealed, Sent, Session } from './types.ts'

// Bluesky. The package does the login and signs the requests; what is asked for is plain JSON
// (https://atproto.com/specs/oauth, com.atproto.repo.*). The package's errors contain the whole
// request with its key: none of them leaves this file, only words and codes of our own.

export type BlueskyError = 'address' | 'unreachable' | 'expired' | 'refused'
export class BlueskyLoginError extends Error {
  code: BlueskyError
  constructor(code: BlueskyError) {
    super(`bluesky login: ${code}`)
    this.code = code
  }
}
export type BlueskyAccount = Pick<Link, 'accountId' | 'address' | 'server' | 'limit'>

const SCOPE = 'atproto repo:app.bsky.feed.post blob:image/*'
export const POSTS = 'app.bsky.feed.post'
export const PUBLIC = 'https://public.api.bsky.app'
const GRAPHEMES = 300
const THUMB_BYTES = 1_000_000
const EDIT_MS = 5 * 60_000
const WAIT_MS = 10 * 60_000
const MAX_WAITING = 200
// The largest answer of a real login has 1.6 KB (measured 2027-01-02).
const LOGIN_BYTES = 64 * 1024

const CONNECT_AGAIN = 'Bluesky no longer accepts this connection. Connect it again.'
const NO_ANSWER = 'Bluesky could not be reached.'
const BUSY = 'Bluesky is not taking this right now.'
const NOT_TAKEN = 'Bluesky did not accept this.'
const UNCLEAR = 'Bluesky gave no clear answer.'

// Proves to Bluesky which site RSC is. Made once by the caller and kept; it opens no account.
export function blueskyClientKey(): string {
  const { kty, crv, x, y, d } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
  return JSON.stringify({ kty, crv, x, y, d, alg: 'ES256', kid: randomUUID() })
}

// The id of the copy: the same for each attempt, so the network itself refuses a second one.
// It must be a TID (https://atproto.com/specs/tid): microseconds, then 10 bits of our choice.
function recordKey(post: Outgoing): string {
  const hash = createHash('sha256').update(post.key).digest()
  let n = (BigInt(Math.max(0, Date.parse(post.createdAt))) * 1000n + BigInt(hash.readUInt16BE(0) % 1000)) << 10n | BigInt(hash.readUInt16BE(2) & 1023)
  let id = ''
  for (let i = 0; i < 13; i++, n >>= 5n) id = '234567abcdefghijklmnopqrstuvwxyz'[Number(n & 31n)] + id
  return id
}

// Without its shape Bluesky shows a picture cut. The size stands in the frame header (SOF) of a JPEG.
function shapeOf(jpeg: Buffer): { aspectRatio?: { width: number; height: number } } {
  for (let at = 2; at + 9 <= jpeg.length && jpeg[at] === 0xff; at += 2 + jpeg.readUInt16BE(at + 2)) {
    const mark = jpeg[at + 1]
    if (mark < 0xc0 || mark > 0xcf || mark === 0xc4 || mark === 0xc8 || mark === 0xcc) continue
    const height = jpeg.readUInt16BE(at + 5), width = jpeg.readUInt16BE(at + 7)
    return width && height ? { aspectRatio: { width, height } } : {}
  }
  return {}
}

// The text and what in it is a link or a tag, as the record has it.
function wording(post: Outgoing, limit: number, o: { linkBack: boolean; answers: string | null }) {
  const { text, links, tags } = copyText(post.html, 'bluesky', { url: post.url, limit, ...o })
  const facets = [
    ...links.map(({ byteStart, byteEnd, uri }) => ({ index: { byteStart, byteEnd }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] })),
    ...tags.map(({ byteStart, byteEnd, tag }) => ({ index: { byteStart, byteEnd }, features: [{ $type: 'app.bsky.richtext.facet#tag', tag }] })),
  ]
  return { text, facets: facets.length ? facets : undefined }
}

interface Found { cid: string; value: Record<string, unknown> }
interface Ref { uri: string; cid: string }
// The connection in use. `over`: Bluesky ended it, and its row is gone.
interface Open { session: OAuthSession; over(): boolean }
// How an attempt ends early.
class Stop extends Error {
  outcome: Exclude<Outcome<never>, { ok: never }>
  constructor(outcome: Stop['outcome']) {
    super('stopped')
    this.outcome = outcome
  }
}
const busy = (status: number) => status === 401 || status === 408 || status === 429
const no = (status: number) => status >= 400 && status < 500 && !busy(status)

export function createBluesky({ publicUrl, clientKey, ...deps }: RequestDeps & { publicUrl: string; clientKey: string }) {
  const safeFetch = createSafeFetch(deps)
  const ask = createAsk(deps)
  // For the package. It checks what a login or a renewal answers with zod, which makes a note for
  // every wrong entry of a list: a few MB from a hostile server end core. Only a request with the
  // member's access is about a post; the package sets that header, no server can.
  const packageFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const res = await safeFetch(request)
    if (!request.headers.has('authorization') && (await res.clone().arrayBuffer()).byteLength > LOGIN_BYTES) throw new RequestError(true)
    return res
  }

  const clientMetadata = () => {
    const { kty, crv, x, y, alg, kid } = JSON.parse(clientKey) as Record<string, string>
    return {
      client_id: `${publicUrl}/bluesky-client.json`, client_name: `RSC (${new URL(publicUrl).host})`, client_uri: publicUrl,
      redirect_uris: [`${publicUrl}/connect/bluesky`], scope: SCOPE, application_type: 'web',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_signing_alg: 'ES256', dpop_bound_access_tokens: true,
      jwks: { keys: [{ kty, crv, x, y, alg, kid, use: 'sig' }] },
    }
  }

  // A client of the package for one login or one use, never shared: it knows sessions only by
  // account, and a login ends the session it finds for the same one. `row` names the lock: new
  // keys work once, so whoever comes second must wait and read them.
  async function clientFor(row: string, sessionStore: NodeSavedSessionStore, waiting = new Map<string, NodeSavedState>()) {
    return new NodeOAuthClient({
      clientMetadata: clientMetadata() as ConstructorParameters<typeof NodeOAuthClient>[0]['clientMetadata'],
      keyset: [await JoseKey.fromJWK(clientKey)],
      fetch: packageFetch, safeFetch: packageFetch,
      // Not the package's own lookup, which asks the DNS of this machine, outside our guard and
      // deadline. The package checks the answer against the account's own document.
      handleResolver: PUBLIC,
      requestLock: (_name, work) => requestLocalLock(row, work),
      stateStore: { get: (k) => waiting.get(k), set: (k, v) => void waiting.set(k, v), del: (k) => void waiting.delete(k) },
      sessionStore,
    })
  }

  const rowOf = ({ memberId, browser }: Link) => `rsc bluesky ${memberId} ${browser}`

  async function open(s: Session): Promise<Open> {
    let over = false
    const client = await clientFor(rowOf(s.link), {
      get: () => (over ? undefined : (s.keys as unknown as NodeSavedSession)),
      set: (_did, keys) => s.save(keys as unknown as Sealed),
      // Only when the access is over, not when a server is out of reach.
      del: () => { if (!over) { over = true; s.over() } },
    })
    try {
      return { session: await client.restore(s.link.accountId), over: () => over }
    } catch {
      throw new Stop(over ? { refused: CONNECT_AGAIN } : { later: NO_ANSWER })
    }
  }

  // The way out of every attempt. A failure nobody expected here came before anything was written.
  const attempt = async <T>(work: () => Promise<Outcome<T>>): Promise<Outcome<T>> => {
    try {
      return await work()
    } catch (err) {
      return err instanceof Stop ? err.outcome : { later: NO_ANSWER }
    }
  }

  // Null: something may have been done there or not.
  async function write({ session, over }: Open, method: string, body: object | Buffer): Promise<Response | null> {
    const binary = Buffer.isBuffer(body)
    let res: Response | null = null
    try {
      res = await session.fetchHandler(`/xrpc/com.atproto.repo.${method}`, {
        method: 'POST', headers: { 'content-type': binary ? 'image/jpeg' : 'application/json' }, body: binary ? new Uint8Array(body) : JSON.stringify(body),
      })
    } catch (err) {
      // Anything but a request that failed came before it: the renewal of the keys.
      if (!over() && !(err instanceof RequestError && err.sent)) throw new Stop({ later: NO_ANSWER })
    }
    if (over()) throw new Stop({ refused: CONNECT_AGAIN })
    if (res && busy(res.status)) throw new Stop({ later: BUSY })
    return res
  }

  // What is there, asked without a key at the account's own server: the public address learns of
  // a post a little later. Null: surely nothing. Undefined: no answer.
  async function find(s: Session, repo: string, rkey: string): Promise<Found | null | undefined> {
    const server = (s.keys as unknown as Partial<NodeSavedSession>).tokenSet?.aud ?? s.link.server
    const url = new URL('/xrpc/com.atproto.repo.getRecord', server)
    url.search = new URLSearchParams({ repo, collection: POSTS, rkey }).toString()
    const got = await ask(url.href).catch(() => null)
    const body = Object(got?.body) as Partial<Found> & { error?: unknown }
    if (got?.status === 200 && typeof body.cid === 'string' && body.value && typeof body.value === 'object') return body as Found
    return body.error === 'RecordNotFound' ? null : undefined
  }

  async function upload(o: Open, jpeg: Buffer): Promise<object> {
    const res = await write(o, 'uploadBlob', jpeg)
    const blob = res?.ok ? Object(await res.json().catch(() => null)).blob : null
    if (blob && typeof blob === 'object') return blob
    throw new Stop(res && no(res.status) ? { refused: 'Bluesky did not accept a picture.' } : { later: NO_ANSWER })
  }

  // The account a handle belongs to, or null if there is none.
  async function didOf(handle: string): Promise<string | null> {
    const got = await ask(`${PUBLIC}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`)
    if (got.status === 400) return null
    const { did } = Object(got.body)
    if (got.status !== 200 || typeof did !== 'string') throw new Stop({ later: NO_ANSWER })
    return did
  }

  // The post at an address of bsky.app and the first one of its thread. Null: not there.
  async function threadOf(address: string): Promise<{ root: Ref; parent: Ref } | null> {
    const [, who, rkey] = /^https:\/\/bsky\.app\/profile\/([\w.:%-]+)\/post\/(\w+)\/?(?:[?#].*)?$/.exec(address) ?? []
    if (!who) return null
    const did = who.startsWith('did:') ? who : await didOf(who)
    if (did === null) return null
    const got = await ask(`${PUBLIC}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(`at://${did}/${POSTS}/${rkey}`)}`)
    if (no(got.status)) return null
    const posts = Object(got.body).posts
    if (got.status !== 200 || !Array.isArray(posts)) throw new Stop({ later: NO_ANSWER })
    const ref = (v: unknown): Ref | null => {
      const { uri, cid } = Object(v)
      return typeof uri === 'string' && typeof cid === 'string' ? { uri, cid } : null
    }
    const parent = ref(posts[0])
    return parent && { root: ref(Object(posts[0].record).reply?.root) ?? parent, parent }
  }

  // Logins on their way, by the package's own state. The keys of a login are only here.
  const logins = new Map<string, { state: string; client: NodeOAuthClient; kept: Map<string, NodeSavedSession> }>()

  // What the text needs besides its words: not what the card or the thread around it shows.
  const around = (post: Outgoing, cardUrl: unknown, isReply: boolean) =>
    ({ linkBack: cardUrl !== post.url, answers: isReply || (post.quotes && cardUrl === post.answers) ? null : post.answers })

  const client: NetworkClient = {
    send: (s, post) => attempt<Sent>(async () => {
      const reply = post.replyTo ? await threadOf(post.replyTo) : null
      const o = await open(s)
      const card = post.pictures.length ? null : post.card
      const images = []
      for (const { jpeg, alt } of post.pictures) images.push({ image: await upload(o, jpeg), alt, ...shapeOf(jpeg) })
      // A card is worth sending without a picture that Bluesky does not want.
      const thumb = card?.picture && card.picture.length <= THUMB_BYTES
        ? await upload(o, card.picture).catch((err) => { if (!(err instanceof Stop && 'refused' in err.outcome) || o.over()) throw err }) : undefined
      const rkey = recordKey(post)
      const sent: Sent = { remoteId: `at://${s.link.accountId}/${POSTS}/${rkey}`, url: `https://bsky.app/profile/${s.link.accountId}/post/${rkey}` }
      const res = await write(o, 'createRecord', {
        repo: s.link.accountId, collection: POSTS, rkey,
        record: {
          $type: POSTS, createdAt: new Date(post.createdAt).toISOString(),
          ...wording(post, s.link.limit, around(post, card?.url, reply !== null)),
          ...(reply ? { reply } : {}),
          ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {}),
          ...(card ? { embed: { $type: 'app.bsky.embed.external', external: { uri: card.url, title: card.title, description: card.description, thumb } } } : {}),
        },
      })
      if (res?.ok) return { ok: sent }
      // Also after a no: an earlier attempt may have got there, and then this one is refused.
      const there = await find(s, s.link.accountId, rkey)
      if (there) return { ok: sent }
      if (res && no(res.status)) return { refused: NOT_TAKEN }
      return there === null ? { later: NO_ANSWER } : { unclear: UNCLEAR }
    }),

    // Only the text: the card, the pictures and what it answers stay as they were sent.
    edit: (s, sent, post) => attempt<Sent>(async () => {
      const [, , repo, , rkey] = sent.remoteId.split('/')
      const old = await find(s, repo, rkey)
      if (old === undefined) return { later: NO_ANSWER }
      if (old === null) return { refused: 'The copy is no longer on Bluesky.' }
      const cardUrl = Object(Object(old.value.embed).external).uri
      const words = wording(post, s.link.limit, around(post, cardUrl, !!old.value.reply))
      const done = (r: Found) => r.value.text === words.text && isDeepStrictEqual(r.value.facets, words.facets)
      if (done(old)) return { ok: sent }
      if (!(Date.now() - Date.parse(String(old.value.createdAt)) <= EDIT_MS)) return { refused: 'Bluesky allows changes only in the first five minutes.' }
      const res = await write(await open(s), 'putRecord', { repo, collection: POSTS, rkey, swapRecord: old.cid, record: { ...old.value, ...words } })
      if (res?.ok) return { ok: sent }
      if (res && no(res.status)) return { refused: NOT_TAKEN }
      const there = await find(s, repo, rkey)
      if (there && done(there)) return { ok: sent }
      return there === undefined ? { unclear: UNCLEAR } : { later: NO_ANSWER }
    }),

    remove: (s, sent) => attempt<null>(async () => {
      const [, , repo, , rkey] = sent.remoteId.split('/')
      const res = await write(await open(s), 'deleteRecord', { repo, collection: POSTS, rkey })
      if (res?.ok) return { ok: null }
      const there = await find(s, repo, rkey)
      if (there === null) return { ok: null }
      if (res && no(res.status)) return { refused: NOT_TAKEN }
      return there ? { later: NO_ANSWER } : { unclear: UNCLEAR }
    }),

    // The row is the caller's: it is deleted whatever happens here.
    async signOut(s) {
      try {
        await (await clientFor(rowOf(s.link), { get: () => s.keys as unknown as NodeSavedSession, set: () => {}, del: () => {} })).revoke(s.link.accountId)
      } catch { /* best effort */ }
    },
  }

  return {
    ...client,
    clientMetadata,

    // Where to send the member. `state`: the caller's own mark of who began this login.
    async begin(typed: string, state: string): Promise<string> {
      const handle = typed.trim().replace(/^@/, '')
      if (handle.length > 253 || !/^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(handle)) throw new BlueskyLoginError('address')
      const waiting = new Map<string, NodeSavedState>(), kept = new Map<string, NodeSavedSession>()
      let address: URL
      try {
        if (await didOf(handle) === null) throw new BlueskyLoginError('address')
        const client = await clientFor(`rsc bluesky login ${randomUUID()}`, { get: (k) => kept.get(k), set: (k, v) => void kept.set(k, v), del: (k) => void kept.delete(k) }, waiting)
        address = await client.authorize(handle)
        if (address.protocol !== 'https:') throw new BlueskyLoginError('unreachable')
        for (const id of logins.keys()) if (logins.size >= MAX_WAITING) logins.delete(id)
        for (const id of waiting.keys()) {
          logins.set(id, { state, client, kept })
          setTimeout(() => logins.delete(id), WAIT_MS).unref()
        }
      } catch (err) {
        throw err instanceof BlueskyLoginError ? err : new BlueskyLoginError('unreachable')
      }
      return address.href
    },

    // `params`: what the browser brought back. `state`: the mark this browser and member have. It
    // is compared before anything else, or a stranger's link could connect their account.
    async finish(params: URLSearchParams, state: string): Promise<{ account: BlueskyAccount; keys: Sealed }> {
      const id = params.get('state') ?? ''
      const login = logins.get(id)
      if (!login || login.state !== state) throw new BlueskyLoginError('expired')
      logins.delete(id)
      // The package checks who answers, but lets a server leave it out that does not promise it.
      if (params.has('error') || !params.has('code') || !params.has('iss')) throw new BlueskyLoginError('refused')
      try {
        const { session } = await login.client.callback(params)
        const keys = login.kept.get(session.did)!
        // Not the handle that was typed: people can choose another account at the login server.
        const handle = await login.client.identityResolver.resolve(session.did).then((who) => who.handle, () => 'handle.invalid')
        return {
          account: { accountId: session.did, address: handle === 'handle.invalid' ? session.did : handle, server: new URL(keys.tokenSet.aud).origin, limit: GRAPHEMES },
          keys: keys as unknown as Sealed,
        }
      } catch (err) {
        const { cause } = err as Error
        throw new BlueskyLoginError(!cause || (cause instanceof OAuthResponseError && cause.status < 500) ? 'refused' : 'unreachable')
      }
    },
  }
}
export type Bluesky = ReturnType<typeof createBluesky>
