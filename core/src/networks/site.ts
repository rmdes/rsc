// A member's own website, by Micropub (https://www.w3.org/TR/micropub/). It names its login server and its
// Micropub address itself, and everything it says is a stranger's. Posts go there as what they are.
import { createHash, randomBytes } from 'node:crypto'
import { pkce, websiteAddress, WebsiteLoginError, type LoginServer, type WebsiteClient } from '../domain/website-login.ts'
import { sameHost } from '../domain/same-page.ts'
import { webUrl } from '../webmentions/rules.ts'
import { createAsk, RequestError, type Answer, type Ask, type RequestDeps } from './request.ts'
import type { CopyPicture, Link, NetworkClient, Outcome, Outgoing, Sealed, Sent, Session } from './types.ts'

export type SiteError = 'address' | 'unreachable' | 'no-login' | 'no-micropub' | 'refused' | 'no-create'
export class SiteLoginError extends Error {
  code: SiteError
  constructor(code: SiteError) {
    super(`own site: ${code}`)
    this.code = code
  }
}

// A login that was begun. Holds a secret: only in memory.
export interface SitePending { url: string; state: string; server: LoginServer & { token: string; micropub: string }; asked: string; redirectUri: string; clientId: string; verifier: string }

const SCOPE = 'create update delete media'
const NO_ANSWER = 'Your website did not answer.'
const OVER = 'The connection to your website is over. Connect again.'
const GONE = 'The post is no longer on your website.'
const NO_LIMIT = 1_000_000

const fields = (v: unknown): Record<string, unknown> => Object(v)
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 8192 ? v : null)
const secure = (v: unknown): string | null => { const u = webUrl(v); return u?.protocol === 'https:' ? u.href : null }
const good = (a: Answer): boolean => a.status >= 200 && a.status < 300
type Failed = Exclude<Outcome<never>, { ok: never }>

export function createSite({ publicUrl, website, ...deps }: RequestDeps & { publicUrl: string; website: Pick<WebsiteClient, 'discover' | 'vouched'> }) {
  const ask = createAsk(deps)
  const clientId = `${publicUrl}/client-metadata.json`

  // ---- connecting ----

  const asks = (url: string, a: Ask): Promise<Answer> => ask(url, a).then((got) => {
    if (got.status === 429 || got.status >= 500) throw new SiteLoginError('unreachable')
    return got
  }, () => { throw new SiteLoginError('unreachable') })
  const told = <T>(work: Promise<T>): Promise<T> => work.catch((err) => { throw err instanceof WebsiteLoginError ? new SiteLoginError(err.code) : err })

  // wayBack: the address to come back to, which every login server has of its own.
  async function begin(typed: unknown, wayBack: (server: LoginServer) => string): Promise<SitePending> {
    const asked = websiteAddress(typed)
    if (asked === null) throw new SiteLoginError('address')
    const server = await told(website.discover(asked, true))
    // An address that only leads on to another site speaks for that one: it is the other one that is connected.
    const really = sameHost(asked, server.me) ? asked : server.me
    const { token, micropub } = server
    if (!micropub) throw new SiteLoginError('no-micropub')
    if (!token) throw new SiteLoginError('no-login')
    const { verifier, challenge } = pkce(), state = randomBytes(24).toString('base64url'), redirectUri = wayBack(server)
    const url = new URL(server.endpoint)
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256', scope: SCOPE, me: server.me })) url.searchParams.set(k, v)
    return { url: url.href, state, server: { ...server, token, micropub }, asked: really, redirectUri, clientId, verifier }
  }

  async function finish(p: SitePending, code: string, issuer: unknown): Promise<{ account: Pick<Link, 'accountId' | 'address' | 'server' | 'limit'>; keys: Sealed }> {
    if (issuer !== p.server.issuer) throw new SiteLoginError('refused')
    const got = await asks(p.server.token, { method: 'POST', form: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: p.clientId, redirect_uri: p.redirectUri, code_verifier: p.verifier }) })
    const { access_token, refresh_token, scope, me } = fields(got.body)
    const token = text(access_token)
    if (!good(got) || token === null) throw new SiteLoginError('refused')
    const keys: Sealed = { token, refresh: text(refresh_token), tokenUrl: p.server.token, revokeUrl: p.server.revoke, micropub: p.server.micropub, media: null }
    try {
      const said = await told(website.vouched(p.server, p.asked, me))
      // The key is for that website, which may be another one with the same login server: only it may see the key.
      if (said !== p.asked && said !== p.server.me) {
        const theirs = await told(website.discover(said, true))
        if (!theirs.micropub) throw new SiteLoginError('no-micropub')
        if (!sameHost(theirs.me, said)) throw new SiteLoginError('refused')
        keys.micropub = theirs.micropub
      }
      // Without a word about it everything was given.
      if (typeof scope === 'string' && !scope.split(/\s+/).some((s) => s === 'create' || s === 'post')) throw new SiteLoginError('no-create')
      const micropub = String(keys.micropub), config = await ask(`${micropub}${micropub.includes('?') ? '&' : '?'}q=config`, { key: token }).catch(() => null)
      keys.media = config && good(config) ? secure(fields(config.body)['media-endpoint']) : null
      const { host, pathname, origin } = new URL(said)
      return { account: { accountId: said, address: `${host}${pathname === '/' ? '' : pathname}`, server: origin, limit: NO_LIMIT }, keys }
    } catch (err) {
      await revoke(keys)
      throw err
    }
  }

  // Older servers take it back at the address that gave it.
  const revoke = async (keys: Sealed): Promise<void> => {
    const url = text(keys.revokeUrl)
    await ask(url ?? String(keys.tokenUrl), { method: 'POST', form: new URLSearchParams({ ...(url ? {} : { action: 'revoke' }), token: String(keys.token) }) }).catch(() => {})
  }

  // ---- posts ----

  // A key that ended is changed for a new one, if the site gave the means. Once for each request.
  const renewing = new Map<string, Promise<boolean>>() // one at a time for a member: such a means can work only once
  function renew(s: Session): Promise<boolean> {
    const { memberId } = s.link
    const work = renewing.get(memberId) ?? renewNow(s).finally(() => renewing.delete(memberId))
    renewing.set(memberId, work)
    return work
  }
  async function renewNow(s: Session): Promise<boolean> {
    const { refresh, tokenUrl } = s.keys
    if (typeof refresh !== 'string') return false
    const got = await ask(String(tokenUrl), { method: 'POST', form: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId }) }).catch(() => null)
    const token = got && good(got) ? text(fields(got.body).access_token) : null
    if (token === null) return false
    s.save({ ...s.keys, token, refresh: text(fields(got!.body).refresh_token) ?? refresh })
    return true
  }

  // `publishes`: without a clear answer it may have happened, and Micropub knows no repetition.
  async function call(s: Session, url: string, a: Ask, publishes = false): Promise<{ ok: Answer } | Failed & { status?: number }> {
    for (let again = true; ; again = false) {
      let got: Answer
      const key = s.keys.token as string
      try {
        got = await ask(url, { method: 'POST', ...a, key })
      } catch (err) {
        return publishes && (err as RequestError).sent ? { unclear: NO_ANSWER } : { later: NO_ANSWER }
      }
      const { status } = got
      if (good(got)) return { ok: got }
      if (status === 401) {
        // Another request may have brought a new one meanwhile.
        if (again && (s.keys.token !== key || await renew(s))) continue
        s.over()
        return { refused: OVER, status }
      }
      if (status === 429) return { later: 'Your website asks to wait.', status }
      if (status === 501) return { refused: 'Your website does not take this type of post.', status }
      if (status >= 500) return publishes ? { unclear: NO_ANSWER, status } : { later: NO_ANSWER, status }
      return { refused: status === 403 ? 'Your website does not allow RSC to do this.' : `Your website refused it (${status}).`, status }
    }
  }
  const failed = ({ status: _, ...words }: Failed & { status?: number }): Failed => words as Failed

  async function upload(s: Session, pictures: CopyPicture[]): Promise<{ ok: { value: string; alt: string }[] } | Failed> {
    const list: { value: string; alt: string }[] = []
    const media = text(s.keys.media)
    if (pictures.length && media === null) return { refused: 'Your website takes no pictures from RSC.' }
    for (const p of pictures) {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(p.jpeg)], { type: 'image/jpeg' }), `${createHash('sha256').update(p.jpeg).digest('hex').slice(0, 20)}.jpg`) // some sites keep the name
      const got = await call(s, media!, { form })
      if (!('ok' in got)) return failed(got)
      const value = secure(got.ok.location)
      if (value === null) return { refused: 'Your website did not say where it put a picture.' }
      list.push({ value, alt: p.alt })
    }
    return { ok: list }
  }

  // For an edit: what is empty now goes there too.
  const rsvp = (post: Outgoing) => (post.site!.rsvp ? { rsvp: [post.site!.rsvp] } : {})
  const event = ({ site }: Outgoing) => (site!.event ? { start: [site!.event.start], ...(site!.event.end && { end: [site!.event.end] }), ...(site!.event.place && { location: [site!.event.place] }) } : {})
  const emptied = ({ site, pictures }: Outgoing): string[] => [...(site!.hadCategories && !site!.categories.length ? ['category'] : []), ...(site!.event && !site!.event.end ? ['end'] : []), ...(site!.event && !site!.event.place ? ['location'] : []), ...(site!.markdown ? [] : ['content']), ...(site!.pictures === 'new' && !pictures.length ? ['photo'] : [])]
  const words = ({ site }: Outgoing) => ({ ...(site!.categories.length && { category: site!.categories }), ...(site!.title && { name: [site!.title] }), ...(site!.markdown && { content: [site!.markdown] }) })

  async function send(s: Session, post: Outgoing): Promise<Outcome<Sent>> {
    const photo = await upload(s, post.pictures)
    if (!('ok' in photo)) return photo
    const got = await call(s, String(s.keys.micropub), {
      json: { type: [post.site!.event ? 'h-event' : 'h-entry'], properties: { published: [post.createdAt], ...words(post), ...event(post), ...(post.site!.about && { [post.site!.about.property]: [post.site!.about.url] }), ...rsvp(post), ...(photo.ok.length && { photo: photo.ok }) } },
    }, true)
    if (!('ok' in got)) return failed(got)
    const url = secure(got.ok.location)
    // Everybody will follow this link, and it decides what counts as the same post.
    return url && sameHost(url, s.link.accountId) ? { ok: { remoteId: url, url } } : { unclear: 'Your website did not say where the post is.' }
  }

  async function edit(s: Session, sent: Sent, post: Outgoing): Promise<Outcome<Sent>> {
    const photo = await upload(s, post.pictures)
    if (!('ok' in photo)) return photo
    const got = await call(s, String(s.keys.micropub), {
      json: { action: 'update', url: sent.remoteId, replace: { ...words(post), ...event(post), ...rsvp(post), ...(photo.ok.length && { photo: photo.ok }) }, ...(emptied(post).length && { delete: emptied(post) }) },
    }, true)
    if (!('ok' in got)) return got.status === 404 || got.status === 410 ? { refused: GONE } : failed(got)
    // A new title can give it a new address.
    const url = secure(got.ok.location)
    return { ok: url && sameHost(url, s.link.accountId) ? { remoteId: url, url } : sent }
  }

  async function remove(s: Session, sent: Sent): Promise<Outcome<null>> {
    const got = await call(s, String(s.keys.micropub), { json: { action: 'delete', url: sent.remoteId } }, true)
    return 'ok' in got || got.status === 404 || got.status === 410 ? { ok: null } : failed(got)
  }

  const client: NetworkClient = { send, edit, remove, signOut: (s) => revoke(s.keys) }
  return { ...client, begin, finish, mayRepeat: (): boolean => false }
}
export type SiteClient = ReturnType<typeof createSite>
