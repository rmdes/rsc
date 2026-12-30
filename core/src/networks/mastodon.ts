import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { pkce, websiteAddress } from '../domain/website-login.ts'
import { webUrl } from '../webmentions/rules.ts'
import { createAsk, RequestError, type Answer, type Ask, type RequestDeps } from './request.ts'
import { copyText } from './text.ts'
import type { CopyPicture, Link, NetworkClient, Outcome, Outgoing, Sealed, Sent, Session } from './types.ts'

// The client side of the Mastodon API (https://docs.joinmastodon.org/). The server is one a
// member typed, so everything it says is a stranger's.

export type MastodonError = 'unreachable' | 'no-mastodon' | 'refused'
export class MastodonLoginError extends Error {
  code: MastodonError
  constructor(code: MastodonError) {
    super(`mastodon login: ${code}`)
    this.code = code
  }
}

// A login that was begun. Holds secrets: only in memory. `url`: where the member goes, `state`: what must come back.
export interface MastodonPending {
  url: string; state: string; server: string; redirectUri: string
  clientId: string; clientSecret: string; verifier: string; domain: string; limit: number; repeats: boolean
}
export type MastodonAccount = Pick<Link, 'accountId' | 'address' | 'server' | 'limit'>

// "Social.example" or an address on it: the origin of the server. Null: not usable.
export function mastodonServer(typed: unknown): string | null {
  const address = websiteAddress(typed)
  return address && new URL(address).origin
}

// Servers that only speak Mastodon's language say so in brackets, or put their own number
// behind the plus. Forks put a name there and keep Mastodon's memory for keys.
const REAL_MASTODON = /^([4-9]|\d{2,})\.\d+\.\d+([-+][a-z][\w.+-]*)?$/i

// The part behind the @ in its people's names, from its /api/v2/instance. Not always the address
// it stands at: @mia@example.com can live on social.example.com.
export function domainOf(server: string, about: unknown): string {
  const { domain } = fields(about)
  return typeof domain === 'string' && /^[\p{L}\p{N}.-]{1,253}(:\d{1,5})?$/u.test(domain) ? domain : new URL(server).host
}

const NO_ANSWER = 'The Mastodon server did not answer.'
const OVER = 'The connection to Mastodon is over. Connect again.'
const GONE = 'The copy is no longer on Mastodon.'

export const fields = (v: unknown): Record<string, unknown> => Object(v)
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 4096 ? v : null)
// Ids go into addresses: no dots or slashes.
export const idOf = (v: unknown): string | null => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : null)
const urlOf = (v: unknown): string | null => { const u = webUrl(v); return u?.protocol === 'https:' ? u.href : null }
const good = (a: Answer) => a.status >= 200 && a.status < 300

type Failed = Exclude<Outcome<never>, { ok: never }>

export function createMastodon({ waitMs = 2000, ...deps }: RequestDeps & { waitMs?: number } = {}) {
  const ask = createAsk(deps)

  // ---- connecting ----

  const login = (url: string, a?: Ask): Promise<Answer> => ask(url, a).then((got) => {
    if (got.status === 429 || got.status >= 500) throw new MastodonLoginError('unreachable')
    return got
  }, () => { throw new MastodonLoginError('unreachable') })

  const revoke = (server: string, clientId: unknown, clientSecret: unknown, token: unknown) =>
    ask(`${server}/oauth/revoke`, { method: 'POST', form: new URLSearchParams({ client_id: String(clientId), client_secret: String(clientSecret), token: String(token) }) }).then(() => {}, () => {})

  async function begin(server: string, redirectUri: string): Promise<MastodonPending> {
    const [oauth, about] = await Promise.all([login(`${server}/.well-known/oauth-authorization-server`), login(`${server}/api/v2/instance`)])
    const known = fields(oauth.body).scopes_supported
    const scope = `${Array.isArray(known) && known.includes('profile') ? 'profile' : 'read:accounts'} write:statuses write:media read:search`
    const app = await login(`${server}/api/v1/apps`, {
      method: 'POST', json: { client_name: 'RSC', redirect_uris: redirectUri, scopes: scope, website: new URL(redirectUri).origin },
    })
    const { client_id, client_secret } = fields(app.body)
    const [clientId, clientSecret] = [text(client_id), text(client_secret)]
    if (!good(app) || clientId === null || clientSecret === null) throw new MastodonLoginError('no-mastodon')
    const { version, configuration } = fields(about.body)
    const limit = fields(fields(configuration).statuses).max_characters
    const { verifier, challenge } = pkce()
    const state = randomBytes(24).toString('base64url')
    // A server that does not know PKCE leaves the challenge unread.
    const url = `${server}/oauth/authorize?${new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state, code_challenge: challenge, code_challenge_method: 'S256',
    })}`
    return {
      url, state, server, redirectUri, clientId, clientSecret, verifier, domain: domainOf(server, about.body),
      limit: Number.isSafeInteger(limit) && (limit as number) > 0 ? (limit as number) : 500,
      repeats: typeof version === 'string' && REAL_MASTODON.test(version),
    }
  }

  async function finish(p: MastodonPending, code: string): Promise<{ account: MastodonAccount; keys: Sealed }> {
    const got = await login(`${p.server}/oauth/token`, {
      method: 'POST',
      form: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: p.redirectUri, code_verifier: p.verifier }),
    })
    const token = text(fields(got.body).access_token)
    if (!good(got) || token === null) throw new MastodonLoginError('refused')
    try {
      const me = await login(`${p.server}/api/v1/accounts/verify_credentials`, { key: token })
      const { id, username } = fields(me.body)
      const accountId = idOf(id)
      if (!good(me) || accountId === null || typeof username !== 'string' || !/^[\w.-]{1,100}$/.test(username)) throw new MastodonLoginError('refused')
      return {
        account: { accountId, address: `${username}@${p.domain}`, server: p.server, limit: p.limit },
        keys: { token, clientId: p.clientId, clientSecret: p.clientSecret, repeats: p.repeats },
      }
    } catch (err) {
      await revoke(p.server, p.clientId, p.clientSecret, token)
      throw err
    }
  }

  // ---- copies ----

  // `publishes`: without a clear answer it may have happened. Every other request can be made again.
  async function call(s: Session, path: string, a: Ask = {}, publishes = false): Promise<{ ok: Answer } | Failed & { status?: number }> {
    let got: Answer
    try {
      got = await ask(s.link.server + path, { ...a, key: s.keys.token as string })
    } catch (err) {
      return publishes && (err as RequestError).sent ? { unclear: NO_ANSWER } : { later: NO_ANSWER }
    }
    const { status } = got
    if (good(got)) return { ok: got }
    if (status === 401) {
      s.over()
      return { refused: OVER, status }
    }
    if (status === 429) return { later: 'The Mastodon server asks to wait.', status }
    if (status >= 500) return publishes ? { unclear: NO_ANSWER, status } : { later: NO_ANSWER, status }
    return { refused: `The Mastodon server refused it (${status}).`, status }
  }
  const failed = ({ status: _, ...words }: Failed & { status?: number }): Failed => words as Failed

  // "@name@server" of the person a real reply answers: without it Mastodon tells them nothing.
  // Empty for the member's own posts, and for what does not look like a name.
  function nameOf(s: Session, account: unknown): string {
    const { id, acct } = fields(account)
    if (id === s.link.accountId || typeof acct !== 'string' || acct.length > 500 || !/^[\p{L}\p{N}_.-]+(@[\p{L}\p{N}_.-]+)?$/u.test(acct)) return ''
    return `@${acct.includes('@') ? acct : `${acct}@${s.link.address.split('@').at(-1)}`}`
  }

  // The post there to answer, and whom to name. Null: the server does not know it.
  async function find(s: Session, address: string): Promise<{ ok: { id: string; name: string } | null } | Failed> {
    const got = await call(s, `/api/v2/search?${new URLSearchParams({ q: address, type: 'statuses', resolve: 'true' })}`)
    if ('refused' in got && got.status !== 401) return { ok: null }
    if (!('ok' in got)) return failed(got)
    const { statuses } = fields(got.ok.body)
    const same = (Array.isArray(statuses) ? statuses : []).map(fields).find((x) => x.url === address || x.uri === address)
    const id = idOf(same?.id)
    return { ok: id === null ? null : { id, name: nameOf(s, same?.account) } }
  }

  async function upload(s: Session, pictures: CopyPicture[]): Promise<{ ok: string[] } | Failed> {
    const ids: string[] = []
    for (const p of pictures) {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(p.jpeg)], { type: 'image/jpeg' }), 'picture.jpg')
      form.set('description', p.alt)
      let got = await call(s, '/api/v2/media', { method: 'POST', form })
      const id = 'ok' in got ? idOf(fields(got.ok.body).id) : null
      // 202, then 206: the server is still working on it, and would refuse a post with it.
      for (let i = 0; i < 15 && id !== null && 'ok' in got && (got.ok.status === 202 || got.ok.status === 206); i++) {
        await sleep(waitMs)
        got = await call(s, `/api/v1/media/${id}`)
      }
      if (!('ok' in got)) return failed(got)
      if (id === null || got.ok.status !== 200) return { later: 'The Mastodon server is not ready with a picture.' }
      ids.push(id)
    }
    return { ok: ids }
  }

  function words(s: Session, post: Outgoing, answers: string | null, name = '', warning = ''): string {
    const counted = warning + (name && `@${name.split('@')[1]} `) // Mastodon does not count the server
    const { text } = copyText(post.html, 'mastodon', { url: post.url, limit: s.link.limit - counted.length, linkBack: true, answers })
    return name ? `${name} ${text}` : text
  }

  async function send(s: Session, post: Outgoing): Promise<Outcome<Sent>> {
    const parent = post.replyTo === null ? { ok: null } : await find(s, post.replyTo)
    if (!('ok' in parent)) return parent
    const media = await upload(s, post.pictures)
    if (!('ok' in media)) return media
    const got = await call(s, '/api/v1/statuses', {
      method: 'POST', headers: { 'idempotency-key': post.key },
      json: { status: parent.ok ? words(s, post, null, parent.ok.name) : words(s, post, post.answers), visibility: 'public', media_ids: media.ok, in_reply_to_id: parent.ok?.id },
    }, true)
    if (!('ok' in got)) return failed(got)
    const { id, url } = fields(got.ok.body)
    const [remoteId, address] = [idOf(id), urlOf(url)]
    return remoteId === null || address === null ? { unclear: 'The Mastodon server did not say where the copy is.' } : { ok: { remoteId, url: address } }
  }

  async function edit(s: Session, sent: Sent, post: Outgoing): Promise<Outcome<Sent>> {
    const path = `/api/v1/statuses/${encodeURIComponent(sent.remoteId)}`
    // Mastodon forgets what an edit leaves out: pictures, and a warning the member set there.
    // Asked without the key, which does not cover reading; the copy is public.
    let read: Answer
    try {
      read = await ask(s.link.server + path)
    } catch {
      return { later: NO_ANSWER }
    }
    if (read.status === 404 || read.status === 410) return { refused: GONE }
    if (read.status === 429 || read.status >= 500) return { later: NO_ANSWER }
    if (!good(read)) return { refused: `The Mastodon server does not show the copy to RSC (${read.status}).` }
    const now = fields(read.body)
    const named = (Array.isArray(now.mentions) ? now.mentions : []).find((m) => fields(m).id === now.in_reply_to_account_id)
    const warning = typeof now.spoiler_text === 'string' ? now.spoiler_text : ''
    const media = await upload(s, post.pictures)
    if (!('ok' in media)) return media
    const got = await call(s, path, {
      method: 'PUT',
      json: {
        status: now.in_reply_to_id ? words(s, post, null, nameOf(s, named), warning) : words(s, post, post.answers, '', warning), media_ids: media.ok,
        sensitive: now.sensitive === true, spoiler_text: warning,
      },
    }, true)
    if (!('ok' in got)) return got.status === 404 || got.status === 410 ? { refused: GONE } : failed(got)
    return { ok: { remoteId: sent.remoteId, url: urlOf(fields(got.ok.body).url) ?? sent.url } }
  }

  async function remove(s: Session, sent: Sent): Promise<Outcome<null>> {
    // Without delete_media the server keeps the pictures for another day.
    const got = await call(s, `/api/v1/statuses/${encodeURIComponent(sent.remoteId)}?delete_media=true`, { method: 'DELETE' }, true)
    return 'ok' in got || got.status === 404 || got.status === 410 ? { ok: null } : failed(got)
  }

  const client: NetworkClient = {
    send, edit, remove,
    signOut: (s) => revoke(s.link.server, s.keys.clientId, s.keys.clientSecret, s.keys.token),
  }
  return {
    ...client, begin, finish,
    // Whether `send` may be tried again after an unclear answer: only where the server is
    // known to remember the key of a post, for one hour.
    mayRepeat: (s: Session): boolean => s.keys.repeats === true,
  }
}
export type MastodonClient = ReturnType<typeof createMastodon>
