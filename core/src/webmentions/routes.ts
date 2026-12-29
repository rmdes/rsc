// POST /webmention: anyone may write here. No session is read; the page is fetched later.
// /me/webmentions* and /admin/webmentions*: the same handlers, for one member or for all.
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { html } from 'hono/html'
import { formLimit, jsonWrite, pageArgs } from '../api/app.ts'
import { registeredOnly } from '../api/auth.ts'
import { normalizeDomain } from '../domain/bans.ts'
import { fixedWindow } from '../fixed-window.ts'
import { clientKey, countingHost, isAddress, siteOf, webUrl, type Mode } from './rules.ts'
import type { Action, Owner, WebmentionStore } from './store.ts'

export interface WebmentionRouteDeps { store: WebmentionStore; publicUrl: string | null; wake: () => void }

const HOUR_MS = 3_600_000
const PER_CLIENT = 120
const PER_CLIENT_AND_SITE = 60
// One customer of a provider may have a whole /48: 65,536 clients.
const PER_NETWORK = 600
const PER_NETWORK_AND_SITE = 120 // or one network could use up a site's share, and that of a whole .co.uk
// All clients together, against many who send about one site. The price: whoever has ten
// clients, or five networks, can use up a named site's share and keep its webmentions out for the hour. So it
// is high, and one client alone (60) or a busy honest site does not come near it.
const PER_SITE = 600

const RECENT = 50
const ACTIONS: readonly unknown[] = ['approve', 'hide', 'show', 'block-person', 'block-site'] satisfies Action[]
const STATES: readonly string[] = ['waiting', 'shown', 'hidden']
const MODES: readonly unknown[] = ['accept', 'hold', 'off']

// "Example.COM." and "https://example.com/x" both name example.com.
function typedSite(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2048) return null
  const s = v.trim()
  const site = normalizeDomain(siteOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`))
  return site && site.length <= 253 && !isAddress(site) ? site : null
}

const FULL = 'there are 1,000 rules already, the most there can be; remove some first'

const readBody = (c: Context): Promise<Record<string, unknown> | null> => c.req.json().catch(() => null)

// Mounted after app.use('/admin/*', authed, requireAdmin()), which gates the admin's routes.
export function mountModerationRoutes(app: Hono, { store, publicUrl }: WebmentionRouteDeps, authed: MiddlewareHandler, limited: MiddlewareHandler): void {
  app.use('/me/webmentions/*', authed, registeredOnly())

  // The owner comes from the session, never from the request.
  function mount(base: string, ownerOf: (c: Context) => Owner, limit: MiddlewareHandler): void {
    const actor = (c: Context): string => c.get('coreUser').id

    app.get(base, (c) => {
      const args = pageArgs(c)
      if (args instanceof Response) return args
      const state = c.req.query('state') ?? 'waiting'
      if (!STATES.includes(state)) return c.json({ error: 'state invalid' }, 400)
      const q = c.req.query('q')
      if (q !== undefined && q.length > 256) return c.json({ error: 'q invalid' }, 400)
      return c.json(store.list(ownerOf(c), { ...args, state: state as 'waiting' | 'shown' | 'hidden', q }))
    })

    // Before /:id, which would take "rules" for an id.
    app.post(`${base}/rules`, limit, jsonWrite, async (c) => {
      const body = await readBody(c)
      const action = body?.action
      if (action !== 'allow' && action !== 'block') return c.json({ error: 'body invalid' }, 400)
      const site = typedSite(body?.site)
      if (!site) return c.json({ error: 'enter a site, such as example.com' }, 400)
      return store.addSiteRule(ownerOf(c), actor(c), { action, site, now: new Date().toISOString() }) === 'ok' ? c.json({ ok: true }) : c.json({ error: FULL }, 409)
    })

    app.delete(`${base}/rules/:id`, limit, (c) =>
      store.removeRule(ownerOf(c), actor(c), Number(c.req.param('id')), new Date().toISOString())
        ? c.json({ ok: true })
        : c.json({ error: 'unknown rule' }, 404))

    app.post(`${base}/:id`, limit, jsonWrite, async (c) => {
      const body = await readBody(c)
      if (!body || !ACTIONS.includes(body.action) || typeof body.changedAt !== 'string') return c.json({ error: 'body invalid' }, 400)
      const result = store.act(ownerOf(c), actor(c), { id: c.req.param('id') ?? '', action: body.action as Action, changedAt: body.changedAt, now: new Date().toISOString() })
      return result === 'ok' ? c.json({ ok: true }) : c.json({ error: result === 'full' ? FULL : result }, result === 'unknown' ? 404 : 409)
    })
  }

  // /settings goes before mount(), for the same reason as /rules.
  app.get('/me/webmentions/settings', (c) => {
    const { id } = c.get('coreUser')
    return c.json({ mode: store.choiceFor(id), siteOn: publicUrl !== null && store.siteOn(), rules: store.listRules(id), waiting: store.countWaiting(id) })
  })
  app.put('/me/webmentions/settings', jsonWrite, async (c) => {
    const mode = (await readBody(c))?.mode
    if (!MODES.includes(mode)) return c.json({ error: 'mode invalid' }, 400)
    store.setMode(c.get('coreUser').id, mode as Mode)
    return c.json({ ok: true })
  })
  app.get('/admin/webmentions/settings', (c) => c.json({
    on: store.siteOn(), defaultMode: store.defaultMode(), rules: store.listRules(null),
    audit: store.recentAudit(RECENT), failures: store.failures(RECENT),
  }))
  app.put('/admin/webmentions/settings', jsonWrite, async (c) => {
    const { on, defaultMode } = (await readBody(c)) ?? {}
    if ((on === undefined && defaultMode === undefined) || (on !== undefined && typeof on !== 'boolean')
      || (defaultMode !== undefined && !MODES.includes(defaultMode))) return c.json({ error: 'body invalid' }, 400)
    store.setSiteSettings(c.get('coreUser').id, { on: on as boolean | undefined, defaultMode: defaultMode as Mode | undefined, now: new Date().toISOString() })
    return c.json({ ok: true })
  })

  mount('/me/webmentions', (c) => c.get('coreUser').id, limited)
  mount('/admin/webmentions', () => null, (_c, next) => next())
}

const badAddress = (name: string): string => `${name} must be an http(s) address without a password, at most 2,048 characters`

const takesNone = (what: 'post' | 'site'): string => `This ${what} does not take responses from other sites.`

type Say = (status: 202 | 400 | 404 | 429 | 503, sentence: string, toPerson?: string) => Response | Promise<Response>

// A person with a browser gets a sentence of their own on a page that leads back. `html` escapes what is put in.
function sayTo(c: Context, back: () => { href: string; text: string } | null): Say {
  return (status, sentence, toPerson = sentence) => {
    if (!c.req.header('accept')?.includes('text/html')) return c.json(status === 202 ? { ok: true } : { error: sentence }, status)
    const link = back()
    return c.html(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Webmention</title></head>
<body style="font-family: sans-serif; margin: 2rem"><p>${toPerson}</p>${link && html`<p><a href="${link.href}">${link.text}</a></p>`}</body></html>
`, status)
  }
}

export function mountWebmentionRoutes(app: Hono, { store, publicUrl, wake }: WebmentionRouteDeps): void {
  const clients = fixedWindow(HOUR_MS, PER_CLIENT)
  const networks = fixedWindow(HOUR_MS, PER_NETWORK)
  const pairs = fixedWindow(HOUR_MS, PER_CLIENT_AND_SITE)
  const networkPairs = fixedWindow(HOUR_MS, PER_NETWORK_AND_SITE)
  const sites = fixedWindow(HOUR_MS, PER_SITE)

  app.post('/webmention', formLimit, async (c) => {
    // Set only once the post was found: what was sent is never repeated in a link.
    let foundId: string | null = null
    const say = sayTo(c, () => publicUrl === null ? null
      : foundId ? { href: `${publicUrl}/post/${foundId}`, text: 'Back to the post' } : { href: `${publicUrl}/`, text: 'Back to the site' })
    if (publicUrl === null) return say(404, 'not found', takesNone('site'))
    // Never no allowance: web's /api/v1 proxy reaches this path too and names no client.
    const client = clientKey(c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? '')
    const tooMany = () => say(429, 'Too many webmentions from you. Try again in an hour.', 'You gave too many addresses. Try again in an hour.')
    // An IPv6 client is four groups, its /48 the first three. Any other stands for itself.
    const network = client.split(':', 3).join(':')
    if (!clients.take(client) || !networks.take(network)) return tooMany()

    const form = await c.req.parseBody().catch((): Record<string, unknown> => ({}))
    const source = webUrl(form.source)
    const target = webUrl(form.target)
    // The post before the refusals, so that each of them leads back to it.
    const page = target ? target.origin + target.pathname : ''
    const posts = new URL(`${publicUrl}/post/`).href
    const postId = page.startsWith(posts) ? page.slice(posts.length) : ''
    const named = postId !== '' && !postId.includes('/')
    const post = named ? store.acceptingPost(postId) : undefined
    if (post) foundId = postId
    if (!source) return say(400, badAddress('source'), 'That is not a web address.')
    if (!target) return say(400, badAddress('target'), 'That is not a post on this site.')
    if (source.href === target.href) return say(400, 'source and target are the same page', 'That is the post itself. Give the address of your own page.')
    const site = siteOf(source.href)
    // An address costs nothing: each would have a site's share, and a block would cover only that one.
    if (isAddress(site)) return say(400, 'source must be on a site with a name, not an IP address', 'That address has numbers in place of a name. Give one such as https://example.com/my-answer.')
    if (site === siteOf(publicUrl)) return say(400, 'source is on this site', 'That address is on this site. Give the address of your own page.')
    if (!named) return say(400, 'target is not a post on this site', 'That is not a post on this site.')
    if (!post) return say(400, 'that post does not take webmentions', takesNone('post'))

    // Only now, so that senseless targets use up no site's share. But before asking whether the
    // member takes any: "too many" would else tell.
    const host = countingHost(site)
    if (!pairs.take(`${client} ${host}`) || !networkPairs.take(`${network} ${host}`)) return tooMany()
    if (!sites.take(host)) return say(429, 'Too many webmentions about that site. Try again in an hour.')
    const thanks = 'Thank you. Your page will be read shortly.'
    // Off: only a page that already answered is read, since it may be gone. A blocked site is
    // not. Both hear the same, or anyone could ask who is blocked and which responses exist.
    if ((post.mode === 'off' && !store.hasResponse(postId, source.href)) || store.blocksSite(post.ownerId, site)) return say(202, thanks)
    if (store.queueRead({ postId, source: source.href, now: new Date().toISOString() }) === 'full') {
      return say(503, 'Too many pages wait to be read. Try again later.')
    }
    wake()
    return say(202, thanks)
  })
}
