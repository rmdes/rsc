// The login for apps: RSC is an IndieAuth server for its members (https://indieauth.spec.indieweb.org/). An app asks to
// post, or only who somebody is, to log them in on its own site: then it gets no key, and nothing is stored. The page
// where one allows an app is web's (routes/apps/allow); it asks here what to show, and says yes here.
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { bodyLimit } from 'hono/body-limit'
import { jsonWrite, NOT_YET } from '../api/app.ts'
import { registeredOnly } from '../api/auth.ts'
import { isString, readJsonBody } from '../api/logical-routes/shared.ts'
import type { Service } from '../domain/service.ts'
import { fixedWindow } from '../fixed-window.ts'
import { appAddress, mayGoBack, placeOf, type AppPage, type AppReader } from './client.ts'
import { RIGHTS, type Apps, type Right } from './store.ts'

const CODE_MS = 10 * 60_000 // as RSC's other codes (networks/devices.ts)
const READ_MS = 10 * 60_000
const HOUR_MS = 60 * 60_000
const MAX_WAITING = 1000

interface Code { memberId: string; handle: string; clientId: string; name: string; back: string; challenge: string; rights: Right[]; shared: string | null; session: string; until: number }

const sha = (v: string): string => createHash('sha256').update(v).digest('base64url')
const same = (a: string, b: string): boolean => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y) }
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function mountAppLogin(app: Hono, { service, authed, publicUrl, apps, readApp, sharedKey, loggedIn }: {
  service: Service
  authed: MiddlewareHandler
  publicUrl: string
  apps: Apps
  readApp: AppReader
  sharedKey: (c: Context) => string | null // of the devices of whoever asks (networks/routes.ts)
  loggedIn: (session: string) => boolean
}): void {
  const member = [authed, registeredOnly(), (async (c, next) => (service.people.isVisible(c.get('coreUser').id) ? next() : c.json(NOT_YET, 403))) as MiddlewareHandler] as const
  const codes = new Map<string, Code>() // by the hash of the code: secrets only in memory
  const read = new Map<string, { page: AppPage; until: number }>()
  const reads = fixedWindow(HOUR_MS, 60)
  const allows = fixedWindow(HOUR_MS, 60)
  const issuer = `${publicUrl}/`

  app.get('/.well-known/oauth-authorization-server', (c) => c.json({
    issuer, authorization_endpoint: `${publicUrl}/indieauth/auth`, token_endpoint: `${publicUrl}/indieauth/token`, revocation_endpoint: `${publicUrl}/indieauth/revoke`,
    scopes_supported: ['profile', ...RIGHTS], response_types_supported: ['code'], grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
  }, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' }))

  // rights: none if it asks only who it is.
  // other: what it asked for besides, which RSC does not give. The member is told (Micropub, 5.4).
  type Asked = { clientId: string; name: string; back: string; state: string; challenge: string; rights: Right[]; other: string[] }
  // `back`: only then the app may be told. Else the person is, and stays here: an address nobody vouched for gets nothing.
  type Refused = { error: 'app' | 'back' | 'busy' } | { error: 'request'; back: string }

  const answer = (back: string, params: Record<string, string>): string => {
    const u = new URL(back)
    for (const [k, v] of Object.entries({ ...params, iss: issuer })) if (v) u.searchParams.set(k, v)
    return u.href
  }

  async function check(memberId: string, q: Record<string, unknown>): Promise<Asked | Refused> {
    const client = appAddress(q.client_id), back = text(q.redirect_uri), now = Date.now()
    if (!client) return { error: 'app' }
    for (const [k, v] of read) if (v.until <= now) read.delete(k)
    let page = read.get(client.href)?.page
    if (!page) {
      if (!reads.take(memberId)) return { error: 'busy' }
      const got = await readApp(client)
      // An app whose page cannot be read can still be answered on its own site.
      page = got ?? { name: null, redirects: [] }
      if (got && read.size < MAX_WAITING) read.set(client.href, { page, until: now + READ_MS })
    }
    if (!mayGoBack(client, page, back)) return { error: 'back' }
    const state = text(q.state), challenge = text(q.code_challenge)
    const refuse = (error: string, why: string): Refused => ({ error: 'request', back: answer(back, { error, error_description: why, state }) })
    if (q.response_type !== 'code') return refuse('unsupported_response_type', 'Only response_type=code is known.')
    if (!/^[\w-]{43}$/.test(challenge) || q.code_challenge_method !== 'S256') return refuse('invalid_request', 'PKCE with S256 is needed.')
    if (state.length > 2048) return refuse('invalid_request', 'state is too long.')
    // `post` is what old apps call it.
    const wanted = new Set(text(q.scope).split(/\s+/).filter(Boolean).map((s) => (s === 'post' ? 'create' : s))), rights = RIGHTS.filter((r) => wanted.has(r))
    if (!rights.length && [...wanted].some((s) => s !== 'profile' && s !== 'email')) return refuse('invalid_scope', `Ask for profile, ${RIGHTS.slice(0, -1).join(', ')} or ${RIGHTS.at(-1)}.`)
    return { clientId: client.href, name: page.name ?? client.hostname, back, state, challenge, rights, other: [...wanted].filter((s) => s !== 'profile' && !(RIGHTS as readonly string[]).includes(s)) }
  }

  app.post('/me/apps/ask', ...member, jsonWrite, async (c) => {
    const asked = await check(c.get('coreUser').id, await readJsonBody(c) ?? {})
    if ('error' in asked) return c.json(asked, 400)
    return c.json({ name: asked.name, place: placeOf(asked.clientId), rights: asked.rights, other: asked.other, no: answer(asked.back, { error: 'access_denied', state: asked.state }) })
  })

  // rights: those that were ticked, of those the app asked for. networks: it may post on. login: yes, tell it who I am.
  app.post('/me/apps/allow', ...member, jsonWrite, async (c) => {
    const body = await readJsonBody(c) ?? {}, me = c.get('coreUser')
    const asked = await check(me.id, Object(body.asked))
    if ('error' in asked) return c.json(asked, 400)
    const ticked = Array.isArray(body.rights) ? body.rights : [], rights = asked.rights.filter((r) => ticked.includes(r))
    if (asked.rights.length ? !rights.length : body.login !== true) return c.json({ url: answer(asked.back, { error: 'access_denied', state: asked.state }) })
    if (!allows.take(me.id)) return c.json({ error: 'busy' }, 400)
    const now = Date.now(), code = randomBytes(32).toString('base64url')
    for (const [k, v] of codes) if (v.until <= now || codes.size >= MAX_WAITING) codes.delete(k)
    codes.set(sha(code), {
      memberId: me.id, handle: me.handle, clientId: asked.clientId, name: asked.name, back: asked.back, challenge: asked.challenge, rights,
      shared: body.networks === true && rights.includes('create') ? sharedKey(c) : null, session: c.get('sessionId'), until: now + CODE_MS,
    })
    return c.json({ url: answer(asked.back, { code, state: asked.state }) })
  })

  app.get('/me/apps', ...member, (c) => c.json({ apps: apps.list(c.get('coreUser').id).map(({ memberId: _, clientId, ...a }) => ({ ...a, place: placeOf(clientId) })) }))
  app.delete('/me/apps/:id', authed, (c) => (apps.remove(c.get('coreUser').id, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'unknown app' }, 404)))

  // ---- what the app asks itself, with no cookie: core gets these directly (Caddyfile, cloudron/nginx.conf) ----

  const small = bodyLimit({ maxSize: 16_384, onError: (c) => c.json({ error: 'invalid_request' }, 413) })
  const form = async (c: Context): Promise<URLSearchParams> => new URLSearchParams(await c.req.text())
  const NO_STORE = { 'cache-control': 'no-store' }

  // People come here from the app; the page is web's.
  app.get('/indieauth/auth', (c) => c.redirect(`${publicUrl}/apps/allow${new URL(c.req.url).search}`, 302))

  // keys: whether one is given for what was allowed. A code for posting is of no use where only names are told.
  async function redeem(c: Context, q: URLSearchParams, keys: boolean): Promise<Response> {
    if (q.get('grant_type') !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400, NO_STORE)
    const id = sha(q.get('code') ?? ''), found = codes.get(id)
    codes.delete(id) // used, also by a request that is wrong
    // A device that was removed meanwhile is logged out: what it allowed is worth nothing.
    const right = found && (keys || !found.rights.length) && found.until > Date.now() && loggedIn(found.session) && q.get('client_id') === found.clientId && q.get('redirect_uri') === found.back && same(sha(q.get('code_verifier') ?? ''), found.challenge)
    const user = right ? await service.getUser(found.memberId) : undefined
    if (!right || !user || !service.people.isVisible(user.id)) return c.json({ error: 'invalid_grant', error_description: 'The code is not known, was used or is too old. Ask again.' }, 400, NO_STORE)
    const { memberId, clientId, name, rights, shared } = found
    const me = `${publicUrl}/u/${user.handle}`, who = { me, profile: { name: user.displayName, url: me } }
    if (!rights.length) return c.json(who, 200, NO_STORE)
    const key = apps.add({ memberId, clientId, name, rights, shared })
    return c.json({ access_token: key, token_type: 'Bearer', scope: rights.join(' '), ...who }, 200, NO_STORE)
  }
  app.post('/indieauth/token', small, async (c) => {
    const q = await form(c)
    return q.get('action') === 'revoke' ? revoke(c, q) : redeem(c, q, true) // revoke: as it was before 2022
  })
  app.post('/indieauth/auth', small, async (c) => redeem(c, await form(c), false))

  // Always the same answer: it tells nothing about a key.
  function revoke(c: Context, q: URLSearchParams): Response {
    const found = apps.byKey(q.get('token') ?? '')
    if (found) apps.remove(found.memberId, found.id)
    return c.json({}, 200, NO_STORE)
  }
  app.post('/indieauth/revoke', small, async (c) => revoke(c, await form(c)))
}
