// What web asks about other networks (spec 2026-12-30-other-networks §1, §2, §4, §5). An error
// from below may hold a key, and app.onError prints whole objects: none leaves this file.
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { createHash, randomBytes } from 'node:crypto'
import { cut } from '@rsc/render/src/card-text.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { jsonWrite, NOT_YET } from '../api/app.ts'
import { registeredOnly } from '../api/auth.ts'
import { isString, readJsonBody } from '../api/logical-routes/shared.ts'
import type { Service } from '../domain/service.ts'
import type { StartDto } from '../logical/types.ts'
import type { Post } from '../domain/types.ts'
import { fixedWindow } from '../fixed-window.ts'
import { BlueskyLoginError, type Bluesky } from './bluesky.ts'
import type { About, Left } from './devices.ts'
import { browserOf, isUnlock } from './keys.ts'
import { MastodonLoginError, mastodonServer, type MastodonClient, type MastodonPending } from './mastodon.ts'
import { SiteLoginError, type SiteClient, type SitePending } from './site.ts'
import type { Act, Copy, Listed, Mode, NetworkStore } from './store.ts'
import type { Link, Network, Sealed, Session } from './types.ts'
import type { NetworkWorker } from './worker.ts'

export interface NetworkRouteDeps {
  store: NetworkStore
  // Null without a public address, which the networks need to come back to.
  on: {
    publicUrl: string
    mastodon: Pick<MastodonClient, 'begin' | 'finish' | 'signOut'>
    bluesky: Pick<Bluesky, 'begin' | 'finish' | 'signOut' | 'clientMetadata'>
    site: Pick<SiteClient, 'begin' | 'finish' | 'signOut'>
    worker: NetworkWorker
  } | null
}

const NETWORKS: Network[] = ['site', 'mastodon', 'bluesky']
const ACTS: readonly unknown[] = ['show', 'remove', 'block'] satisfies Act[]
const MODES: readonly unknown[] = ['show', 'hold', 'off'] satisfies Mode[]
const HOUR_MS = 60 * 60_000
const STARTS_PER_HOUR = 10
const WAIT_MS = 10 * 60_000
const MAX_WAITING = 200
const BLUESKY_EDIT_MS = 5 * 60_000

const failed = (what: string): void => console.error(`other networks: ${what} failed`)
// The cookie, which web hands on. For an app: what stands for it (apps/store.ts).
const unlockOf = (c: Context): string | null => {
  const v = c.get('appDevice') ?? c.req.header('x-rsc-unlock')
  return isUnlock(v) ? v : null
}
const aboutOf = (c: Context): About => ({ name: (c.req.header('x-rsc-device') ?? '').replace(/[^\w .-]/g, '').slice(0, 60), session: c.get('sessionId') })
// What opens the connections of this device. make: as somebody connects here.
function keyOf(store: NetworkStore, c: Context, make = false): string | null {
  const cookie = unlockOf(c)
  return cookie && store.devices.key(c.get('coreUser').id, cookie, aboutOf(c), make)
}
// Whether this connection is to the account that has the copy (as sameAccount in store.ts).
const fits = (l: Link, c: Copy): boolean => l.network === c.network && l.accountId === c.accountId && (c.network !== 'mastodon' || l.server === c.server)
// Each server has a way back of its own, as in website-login-plugin.ts.
const serverId = (server: string): string => createHash('sha256').update(server).digest('hex').slice(0, 32)

// What writing, changing and deleting a post in the browser does to its copies. Never throws.
export function createPostCopies(networks?: NetworkRouteDeps) {
  const { store, on } = networks ?? {}

  // Opened at the last moment, only for these networks, and only for the worker.
  function sessions(c: Context, wanted: Network[]): Session[] {
    const unlock = keyOf(store!, c), { id } = c.get('coreUser')
    return unlock ? wanted.flatMap((n) => store!.openSession(id, n, unlock) ?? []) : []
  }
  const there = (postId: string): Network[] => store!.copiesOf(postId).filter((x) => x.state === 'sent').map((x) => x.network)

  return {
    // Only for a post that is published. asked: `copies` as the form sent it. answerThere: the key of
    // the answer it replies to, noted first, so that a copy becomes a real reply there. Gives the
    // networks that were ticked but are not connected in this browser any more.
    published(c: Context, postId: string, asked: unknown, answerThere: unknown): Network[] {
      if (!store) return []
      try {
        if (isString(answerThere, 1, 64)) store.noteAnswer(postId, answerThere)
      } catch {
        failed('noting what a post answers')
      }
      const { id } = c.get('coreUser')
      const { to, form, member } = Object(asked) as Record<string, unknown>
      // Another member: the account was changed after the form was opened.
      if (!on || c.get('sessionIsAnonymous') !== false || member !== id || !Array.isArray(to) || !isString(form, 1, 64)) return []
      const wanted = NETWORKS.filter((n) => to.includes(n))
      try {
        const unlock = keyOf(store, c)
        if (!unlock) return wanted
        store.tick(id, browserOf(unlock, id), wanted)
        const open = sessions(c, wanted)
        on.worker.sendCopies(postId, form, open)
        return wanted.filter((n) => !open.some((s) => s.link.network === n))
      } catch {
        failed('copying a post')
        return []
      }
    },

    // A like, repost or bookmark goes to the member's own website only, as they chose once. asked: `copies` as the
    // form of the New window sent it, which is a choice as well. Gives the site to ask about while nothing is chosen.
    acted(c: Context, postId: string, asked: unknown): string | null {
      if (!store || !on) return null
      try {
        const { id } = c.get('coreUser'), { to, member } = Object(asked) as Record<string, unknown>
        const [session] = sessions(c, ['site'])
        if (!session) return null
        if (member === id && Array.isArray(to)) store.setActsToSite(id, to.includes('site'))
        const chosen = store.actsToSite(id)
        if (chosen) on.worker.sendCopies(postId, postId, [session])
        return chosen === null ? session.link.address : null
      } catch {
        failed('copying a post')
        return null
      }
    },

    // The key that the devices of whoever asks share.
    sharedKey: (c: Context): string | null => (store ? keyOf(store, c) : null),
    // For an app: where it can post on to, with the ticks of the last time.
    targets(c: Context): Link[] {
      const key = store && on && keyOf(store, c)
      return key ? store!.mine(c.get('coreUser').id, browserOf(key, c.get('coreUser').id)) : []
    },
    // Where posts are as well, for everybody to see.
    addresses: (postIds: string[]): Map<string, { url: string }[]> => store?.of(postIds) ?? new Map(),
    // Where the app says. What the member ticked in RSC stays as it is.
    fromApp(c: Context, postId: string, to: Network[]): void {
      if (!store || !on || !to.length) return
      try {
        on.worker.sendCopies(postId, postId, sessions(c, to))
      } catch {
        failed('copying a post')
      }
    },

    edited(c: Context, postId: string): void {
      if (!on) return
      try {
        on.worker.editCopies(postId, sessions(c, there(postId)))
      } catch {
        failed('changing the copies of a post')
      }
    },

    // Before the post is deleted. Answers with what is or may be left there.
    async removed(c: Context, postId: string): Promise<Pick<Copy, 'network' | 'url' | 'state'>[]> {
      if (!on) return []
      try {
        return (await on.worker.removeCopies(postId, sessions(c, there(postId)))).map(({ network, url, state }) => ({ network, url, state }))
      } catch {
        failed('deleting the copies of a post')
        return []
      }
    },
  }
}

export function mountNetworkRoutes(app: Hono, { service, authed, limit, startsOf, networks: { store, on } }: {
  service: Service
  authed: MiddlewareHandler
  limit: MiddlewareHandler
  startsOf: (postIds: string[]) => Map<string, StartDto | null>
  networks: NetworkRouteDeps
}): void {
  const member = [authed, registeredOnly()] as const
  const approved: MiddlewareHandler = async (c, next) => (service.people.isVisible(c.get('coreUser').id) ? next() : c.json(NOT_YET, 403))
  const safely = (what: string, work: (c: Context) => Response | Promise<Response>) => async (c: Context): Promise<Response> => {
    try {
      return await work(c)
    } catch (err) {
      if (err instanceof MastodonLoginError || err instanceof BlueskyLoginError || err instanceof SiteLoginError) return c.json({ error: err.code }, 400)
      failed(what)
      return c.json({ error: 'internal error' }, 500)
    }
  }
  const browser = (c: Context): string => {
    const unlock = keyOf(store, c)
    return unlock ? browserOf(unlock, c.get('coreUser').id) : ''
  }
  const linksHere = (c: Context): Link[] => store.mine(c.get('coreUser').id, browser(c))
  const textOf = (post: Pick<Post, 'content' | 'contentMarkdown'>): string => cut(plaintext(renderPostHtml({ content: post.content, contentMarkdown: post.contentMarkdown, source: 'local' })), 100)

  app.get('/me/networks', ...member, safely('reading the connections', async (c) => {
    const { id } = c.get('coreUser')
    const ring = browser(c), here = store.mine(id, ring), others = store.elsewhere(id, ring)
    const open = await Promise.all(store.openOnes(id).map(async (copy) => {
      const { postId, network, server, url, state, why, postGone } = copy
      const post = postGone ? undefined : await service.getPost(postId)
      return { postId, network, server, url, state, why, postGone, text: post ? textOf(post) : null, here: here.some((l) => fits(l, copy)) }
    }))
    return c.json({
      available: on !== null,
      networks: NETWORKS.map((network) => {
        const link = here.find((l) => l.network === network)
        return { network, here: link ? { address: link.address, ticked: link.ticked } : null, elsewhere: others.find((l) => l.network === network)?.address ?? null }
      }),
      open,
      devices: store.devices.list(id, unlockOf(c)),
      acts: store.actsToSite(id), knownSite: store.knownSite(id),
    })
  }))

  // For the author. edit: what a change of the post now does to the copy.
  app.get('/me/posts/:id/copies', ...member, safely('reading the copies of a post', async (c) => {
    const post = await service.getPost(c.req.param('id') ?? '')
    if (post?.source !== 'local' || post.authorId !== c.get('coreUser').id) return c.json({ error: 'unknown post' }, 404)
    const links = linksHere(c)
    return c.json({
      copies: store.copiesOf(post.id).map((copy) => {
        const { network, state, why, url } = copy
        const here = links.some((l) => fits(l, copy))
        // Bluesky counts from the time of the post, which its copy has too.
        const until = network === 'bluesky' && state === 'sent' ? Date.parse(post.publishedAt) + BLUESKY_EDIT_MS : null
        const edit = state === 'waiting' || state === 'sending' ? 'follows' // it takes the newest text by itself
          : state !== 'sent' || (until !== null && (copy.edited || Date.now() > until)) ? 'no'
          : here ? 'follows' : 'not-connected'
        return { network, state, why, url, here, edit, until: until !== null && edit === 'follows' ? new Date(until).toISOString() : null }
      }),
    })
  }))

  // ---- what came back: a member on their own posts, an admin on all ----

  // Many stand below the same post, whose text is made once.
  function withPostText<T extends Listed>(list: T[]) {
    const texts = new Map<string, string>(), starts = startsOf(list.map((a) => a.postId))
    return list.map(({ content, contentMarkdown, ...a }) => {
      if (!texts.has(a.postId)) texts.set(a.postId, textOf({ content, contentMarkdown }))
      return { ...a, postText: texts.get(a.postId)!, start: starts.get(a.postId) ?? null }
    })
  }

  app.get('/me/networks/answers', ...member, approved, safely('reading what came back', (c) => {
    const { id } = c.get('coreUser')
    const list = (state: 'shown' | 'waiting' | 'removed') => withPostText(store.listOwn(id, state))
    return c.json({ mode: store.mode(id), count: store.countWaiting(id), shown: list('shown'), waiting: list('waiting'), removed: list('removed'), blocked: store.blocked(id) })
  }))

  app.put('/me/networks/mode', ...member, approved, jsonWrite, safely('choosing what is shown', async (c) => {
    const mode = (await readJsonBody(c))?.mode
    if (!MODES.includes(mode)) return c.json({ error: 'mode invalid' }, 400)
    store.setMode(c.get('coreUser').id, mode as Mode)
    return c.json({ ok: true })
  }))

  // Behind the gate of /admin/*.
  app.get('/admin/networks', safely('reading what came back', (c) => {
    const before = c.req.query('before')
    if (before !== undefined && !/^\d{1,15}$/.test(before)) return c.json({ error: 'cursor invalid' }, 400)
    const { answers, nextCursor } = store.listAll(before === undefined ? null : Number(before))
    return c.json({ answers: withPostText(answers), nextCursor, blocked: store.blocked(null) })
  }))

  // The owner comes from the session, never from the request. `on`: it takes a list of gates.
  function mountActs(base: string, gate: MiddlewareHandler[], ownerOf: (c: Context) => string | null): void {
    app.on('POST', [`${base}/answers/:key`], ...gate, jsonWrite, safely('acting on an answer', async (c) => {
      const what = (await readJsonBody(c))?.do
      if (!ACTS.includes(what)) return c.json({ error: 'do invalid' }, 400)
      const end = store.act(ownerOf(c), c.req.param('key') ?? '', what as Act, new Date().toISOString())
      return end === 'ok' ? c.json({ ok: true }) : end === 'unknown' ? c.json({ error: 'unknown answer' }, 404) : c.json({ error: end }, 409)
    }))
    app.on('DELETE', [`${base}/blocks/:id`], ...gate, safely('lifting a block', (c) =>
      store.liftBlock(ownerOf(c), Number(c.req.param('id'))) ? c.json({ ok: true }) : c.json({ error: 'unknown block' }, 404)))
  }
  mountActs('/me/networks', [...member, approved, limit], (c) => c.get('coreUser').id)
  mountActs('/admin/networks', [], () => null)

  if (!on) return
  const { publicUrl, mastodon, bluesky, site, worker } = on
  const starts = fixedWindow(HOUR_MS, STARTS_PER_HOUR)
  const TOO_MANY = { error: 'too-many' }
  // Logins on their way, by their state. They hold secrets: only in memory.
  const logins = new Map<string, { memberId: string } & ({ network: 'mastodon'; login: MastodonPending } | { network: 'site'; login: SitePending })>()
  const waitFor = (entry: typeof logins extends Map<string, infer E> ? E : never): void => {
    const { state } = entry.login
    for (const old of logins.keys()) if (logins.size >= MAX_WAITING) logins.delete(old)
    logins.set(state, entry)
    setTimeout(() => logins.delete(state), WAIT_MS).unref()
  }

  // For web's page of that name, which Bluesky reads: no session.
  app.get('/bluesky-client.json', (c) => c.json(bluesky.clientMetadata()))

  app.post('/me/networks/mastodon/start', ...member, approved, jsonWrite, safely('connecting to Mastodon', async (c) => {
    const { id } = c.get('coreUser')
    const server = mastodonServer((await readJsonBody(c))?.server)
    if (server === null) return c.json({ error: 'address' }, 400)
    if (!starts.take(id)) return c.json(TOO_MANY, 429)
    const login = await mastodon.begin(server, `${publicUrl}/connect/mastodon/${serverId(server)}`)
    waitFor({ memberId: id, network: 'mastodon', login })
    return c.json({ url: login.url, state: login.state })
  }))

  app.post('/me/networks/site/start', ...member, approved, jsonWrite, safely('connecting to a website', async (c) => {
    const { id } = c.get('coreUser')
    const typed = (await readJsonBody(c))?.website
    if (!isString(typed, 1, 2048)) return c.json({ error: 'address' }, 400)
    if (!starts.take(id)) return c.json(TOO_MANY, 429)
    const login = await site.begin(typed, (server) => `${publicUrl}/connect/site/${serverId(server.endpoint)}`)
    waitFor({ memberId: id, network: 'site', login })
    return c.json({ url: login.url, state: login.state })
  }))

  // Likes, reposts and bookmarks to the own website too, from now on. post: the one that was asked about.
  app.put('/me/networks/acts', ...member, approved, limit, jsonWrite, safely('choosing where likes go', async (c) => {
    const { on: yes, post } = await readJsonBody(c) ?? {}
    if (typeof yes !== 'boolean') return c.json({ error: 'on invalid' }, 400)
    const { id } = c.get('coreUser'), unlock = keyOf(store, c)
    store.setActsToSite(id, yes)
    const session = yes && unlock && isString(post, 1, 64) && store.isAct(post) ? store.openSession(id, 'site', unlock) : null
    if (session) worker.sendCopies(post as string, post as string, [session]) // only an own post of this member (store.begin)
    return c.json({ ok: true })
  }))

  // The mark that the login must come back with carries the member too.
  const markOf = (memberId: string, state: string): string => `${memberId} ${state}`

  app.post('/me/networks/bluesky/start', ...member, approved, jsonWrite, safely('connecting to Bluesky', async (c) => {
    const { id } = c.get('coreUser')
    const handle = (await readJsonBody(c))?.handle
    if (!isString(handle, 1, 300)) return c.json({ error: 'address' }, 400)
    if (!starts.take(id)) return c.json(TOO_MANY, 429)
    const state = randomBytes(24).toString('base64url')
    return c.json({ url: await bluesky.begin(handle, markOf(id, state)), state })
  }))

  // Keeps the new access, or gives it back at once.
  const giveBack = ({ link, keys }: Left): Promise<void> => on![link.network].signOut({ link, keys, save: () => {}, over: () => {} })

  async function keep(c: Context, network: Network, { account, keys }: { account: Pick<Link, 'accountId' | 'address' | 'server' | 'limit'>; keys: Sealed }): Promise<Response> {
    const { id } = c.get('coreUser')
    const link = { ...account, memberId: id, network }
    let kept = false
    try {
      // The network took its time: the device may be removed by now.
      const unlock = store.devices.loggedIn(c.get('sessionId')) ? keyOf(store, c, true) : null
      kept = unlock !== null && store.put(unlock, link, keys)
    } finally {
      if (!kept) await giveBack({ link: { ...link, browser: '', ticked: false }, keys })
    }
    if (kept) return c.json({ address: account.address })
    return service.people.isVisible(id) ? c.json({ error: 'other-account' }, 400) : c.json(NOT_YET, 403)
  }

  // state: from the cookie of the browser that began. returned: what the address brought. A link
  // from somebody else has only the second.
  app.post('/me/networks/mastodon/finish', ...member, approved, jsonWrite, safely('connecting to Mastodon', async (c) => {
    const { server, state, returned, code } = await readJsonBody(c) ?? {}
    const unlock = unlockOf(c)
    const found = typeof state === 'string' && state === returned ? logins.get(state) : undefined
    if (!unlock || found?.network !== 'mastodon' || found.memberId !== c.get('coreUser').id) return c.json({ error: 'expired' }, 400)
    logins.delete(found.login.state)
    if (server !== serverId(found.login.server) || !isString(code, 1, 4096)) return c.json({ error: 'refused' }, 400)
    return keep(c, 'mastodon', await mastodon.finish(found.login, code))
  }))

  app.post('/me/networks/site/finish', ...member, approved, jsonWrite, safely('connecting to a website', async (c) => {
    const { server, state, returned, code, iss } = await readJsonBody(c) ?? {}
    const found = typeof state === 'string' && state === returned ? logins.get(state) : undefined
    if (!unlockOf(c) || found?.network !== 'site' || found.memberId !== c.get('coreUser').id) return c.json({ error: 'expired' }, 400)
    logins.delete(found.login.state)
    if (server !== serverId(found.login.server.endpoint) || !isString(code, 1, 4096)) return c.json({ error: 'refused' }, 400)
    return keep(c, 'site', await site.finish(found.login, code, iss))
  }))

  app.post('/me/networks/bluesky/finish', ...member, approved, jsonWrite, safely('connecting to Bluesky', async (c) => {
    const { params, state } = await readJsonBody(c) ?? {}
    const unlock = unlockOf(c)
    if (!unlock || !isString(params, 1, 8192) || !isString(state, 1, 100)) return c.json({ error: 'expired' }, 400)
    return keep(c, 'bluesky', await bluesky.finish(new URLSearchParams(params), markOf(c.get('coreUser').id, state)))
  }))

  // ---- devices ----

  // Before /me/networks/:network, which would take the name.
  app.post('/me/networks/devices/code', ...member, approved, safely('adding a device', (c) => {
    const key = keyOf(store, c)
    return key ? c.json(store.devices.code(c.get('coreUser').id, key)) : c.json({ error: 'not-connected' }, 409)
  }))

  app.post('/me/networks/devices', ...member, approved, jsonWrite, safely('adding a device', async (c) => {
    const { code } = await readJsonBody(c) ?? {}, cookie = unlockOf(c)
    const left = cookie && isString(code, 1, 40) ? store.devices.join(c.get('coreUser').id, cookie, code, aboutOf(c)) : null
    if (!left) return c.json({ error: 'code' }, 400)
    await Promise.all(left.map(giveBack))
    return c.json({ ok: true })
  }))

  // Logs it out too.
  app.delete('/me/networks/devices/:id', ...member, safely('removing a device', async (c) => {
    const { id } = c.get('coreUser'), had = store.elsewhere(id, '')
    if (!store.devices.remove(id, c.req.param('id') ?? '', unlockOf(c), c.get('sessionId'))) return c.json({ error: 'unknown device' }, 404)
    // Nobody can open these any more: what waited for them ends.
    const now = store.elsewhere(id, '')
    for (const { network } of had) if (!now.some((l) => l.network === network)) await worker.disconnect(id, network, null)
    return c.json({ ok: true })
  }))

  app.delete('/me/networks/:network', ...member, safely('disconnecting', async (c) => {
    const network = NETWORKS.find((n) => n === c.req.param('network'))
    if (!network) return c.json({ error: 'unknown network' }, 404)
    const { id } = c.get('coreUser'), unlock = keyOf(store, c)
    await worker.disconnect(id, network, unlock ? store.openSession(id, network, unlock) : null)
    return c.json({ ok: true })
  }))

  app.post('/me/copies/:postId/:network', ...member, limit, jsonWrite, safely('acting on a copy', async (c) => {
    const what = (await readJsonBody(c))?.do
    if (what !== 'again' && what !== 'delete' && what !== 'forget') return c.json({ error: 'do invalid' }, 400)
    const { id } = c.get('coreUser')
    if (what === 'again' && !service.people.isVisible(id)) return c.json(NOT_YET, 403)
    // Only what the member's own list shows: a copy that is well is deleted with its post.
    const copy = store.openOnes(id).find((x) => x.postId === c.req.param('postId') && x.network === c.req.param('network'))
    if (!copy) return c.json({ error: 'unknown copy' }, 404)
    const { postId, network } = copy
    const nothing = () => c.json({ error: 'nothing-to-do' }, 409)
    if (what === 'forget') return store.forget(postId, network, id) ? c.json({ ok: true }) : nothing()
    // Where a copy is known only from an unclear answer, there is no address to delete.
    if (what === 'again' ? copy.postGone : !copy.postGone || copy.state !== 'sent') return nothing()
    const unlock = keyOf(store, c)
    const session = unlock && store.openSession(id, network, unlock)
    if (!session || !fits(session.link, copy)) return c.json({ error: 'not-connected' }, 409)
    if (what === 'again') return worker.tryAgain(postId, session) ? c.json({ ok: true }) : nothing()
    const left = await worker.removeCopies(postId, [session])
    return left.some((x) => x.network === network) ? c.json({ error: 'still-there' }, 409) : c.json({ ok: true })
  }))
}
