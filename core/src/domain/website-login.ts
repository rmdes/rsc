import { createHash, randomBytes } from 'node:crypto'
import { fetchBounded, readCappedBody } from '../logical/acquisition.ts'
import { endpointFromLink } from '../webmentions/send.ts'
import { FETCH_HEADERS, NOT_A_FEED, withDeadline } from './fetch-page.ts'
import { checkFetchHop, type LookupFn } from './push-guard.ts'
import type { readPageLogin as ReadPageLogin } from './read-page.ts'

// The client side of IndieAuth (https://indieauth.spec.indieweb.org/): asks the login server
// that a website names whether the person is the one of that website. Only https, and every
// address is a stranger's: all requests go through the same guard as feeds and pages.

export type WebsiteError = 'address' | 'unreachable' | 'no-login' | 'refused'
export class WebsiteLoginError extends Error {
  code: WebsiteError
  constructor(code: WebsiteError) {
    super(`website login: ${code}`)
    this.code = code
  }
}

// token, revoke, micropub: only for posting there (networks/site.ts).
export interface LoginServer { me: string; endpoint: string; issuer: string; token: string | null; revoke: string | null; micropub: string | null }

// "Ann.example" is https://ann.example/. No port, user, dots in the path or address in numbers,
// as the standard has it. Null: not usable.
export function websiteAddress(typed: unknown): string | null {
  const s = typeof typed === 'string' ? typed.trim() : ''
  if (!s || s.length > 2048 || /\/\.{1,2}(\/|$)/.test(s)) return null
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s.replace(/^http:/i, 'https:') : `https://${s}`
  if (!URL.canParse(full)) return null
  const u = new URL(full)
  u.hash = ''
  u.hostname = u.hostname.replace(/\.$/, '') // the same host
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !u.hostname.includes('.') || /^[\d.]+$|^\[/.test(u.hostname)) return null
  return u.href
}

export const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(48).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const secure = (v: unknown): string | null => (typeof v === 'string' && v.length <= 2048 && URL.canParse(v) && new URL(v).protocol === 'https:' ? new URL(v).href : null)

export function createWebsiteClient({ fetchFn = fetch, lookupFn, readPageLogin, deadlineMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  readPageLogin: typeof ReadPageLogin
  deadlineMs?: number
}) {
  const request = <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> =>
    withDeadline(deadlineMs, work).catch((err) => { throw err instanceof WebsiteLoginError ? err : new WebsiteLoginError('unreachable') })
  const get = (url: string, accept: string) => request(async (signal) => {
    const got = await fetchBounded(url, {
      ...NOT_A_FEED, fetchFn, lookupFn, signal, httpsOnly: true, headers: { ...FETCH_HEADERS, accept }, sourceId: 'website-login',
    })
    if (got.kind !== 'response' || !got.res.ok) throw new WebsiteLoginError('unreachable')
    return { url: got.effectiveUrl, link: got.res.headers.get('link'), body: (await readCappedBody(got.res)).body ?? '' }
  })

  // The login server a website names, and the address of the website after its redirects.
  // posting: also where it takes posts, for which the page itself may have to be read.
  async function discover(website: string, posting = false): Promise<LoginServer> {
    const page = await get(website, 'text/html, */*;q=0.5')
    const me = websiteAddress(page.url)
    if (me === null) throw new WebsiteLoginError('no-login')
    const inHeader = endpointFromLink(page.link, page.url, 'indieauth-metadata'), micropub = endpointFromLink(page.link, page.url, 'micropub')
    // The head is at the start: a long page is cut, not refused.
    const named = inHeader && (micropub || !posting) ? null : await readPageLogin(page.body.slice(0, 500_000), page.url).catch(() => { throw new WebsiteLoginError('unreachable') })
    const metadataUrl = secure(inHeader ?? named?.login)
    // A site that names only an authorization_endpoint is of before 2022: its server has no name
    // to check in the answer, and without that somebody else's server can stand in between.
    if (metadataUrl === null) throw new WebsiteLoginError('no-login')
    const answer = await get(metadataUrl, 'application/json')
    let said: Record<string, unknown>
    try {
      said = Object(JSON.parse(answer.body))
    } catch {
      throw new WebsiteLoginError('no-login')
    }
    const endpoint = secure(said.authorization_endpoint)
    // A server may name only itself. The standard asks for a prefix, but servers for many sites
    // keep their description at the root, so the host is compared.
    const issuer = secure(said.issuer) && new URL(said.issuer as string).origin === new URL(answer.url).origin ? (said.issuer as string) : null
    if (endpoint === null || issuer === null) throw new WebsiteLoginError('no-login')
    return { me, endpoint, issuer, token: secure(said.token_endpoint), revoke: secure(said.revocation_endpoint), micropub: secure(micropub ?? named?.micropub) }
  }

  // The website that a server's answer is about, if the server may speak for it. `asked`: the address the person typed.
  async function vouched(server: LoginServer, asked: string, me: unknown): Promise<string> {
    const said = websiteAddress(me)
    if (said === null) throw new WebsiteLoginError('refused')
    if (said === asked || said === server.me) return said
    // Another address than the one RSC read: only if that page names the same server, or any
    // server could speak for any website.
    const other = await discover(said)
    if (other.endpoint !== server.endpoint || other.issuer !== server.issuer) throw new WebsiteLoginError('refused')
    return said
  }

  return {
    discover, vouched,
    async redeem(a: { server: LoginServer; asked: string; code: string; verifier: string; clientId: string; redirectUri: string }): Promise<string> {
      const said = await request(async (signal) => {
        const guard = await checkFetchHop(a.server.endpoint, lookupFn)
        if (!guard.ok) throw new WebsiteLoginError('unreachable')
        signal.throwIfAborted() // the lookup may outlast the deadline
        const res = await fetchFn(a.server.endpoint, {
          method: 'POST', redirect: 'manual', signal,
          headers: { ...FETCH_HEADERS, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code: a.code, client_id: a.clientId, redirect_uri: a.redirectUri, code_verifier: a.verifier }).toString(),
        })
        if (res.status >= 500) throw new WebsiteLoginError('unreachable')
        if (!res.ok) throw new WebsiteLoginError('refused')
        try {
          return (Object(JSON.parse((await readCappedBody(res)).body ?? '')) as { me?: unknown }).me
        } catch {
          throw new WebsiteLoginError('refused')
        }
      })
      return vouched(a.server, a.asked, said)
    },
  }
}
export type WebsiteClient = ReturnType<typeof createWebsiteClient>
