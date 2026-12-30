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
import type { Post } from '../domain/types.ts'
import { fixedWindow } from '../fixed-window.ts'
import { BlueskyLoginError, type Bluesky } from './bluesky.ts'
import { browserOf, isUnlock } from './keys.ts'
import { MastodonLoginError, mastodonServer, type MastodonClient, type MastodonPending } from './mastodon.ts'
import type { Copy, NetworkStore } from './store.ts'
import type { Link, Network, Sealed, Session } from './types.ts'
import type { NetworkWorker } from './worker.ts'

export interface NetworkRouteDeps {
  store: NetworkStore
  // Null without a public address, which the networks need to come back to.
  on: {
    publicUrl: string
    mastodon: Pick<MastodonClient, 'begin' | 'finish' | 'signOut'>
    bluesky: Pick<Bluesky, 'begin' | 'finish' | 'signOut' | 'clientMetadata'>
    worker: NetworkWorker
  } | null
}

const NETWORKS: Network[] = ['mastodon', 'bluesky']
const HOUR_MS = 60 * 60_000
const STARTS_PER_HOUR = 10
const WAIT_MS = 10 * 60_000
const MAX_WAITING = 200
const BLUESKY_EDIT_MS = 5 * 60_000

const failed = (what: string): void => console.error(`other networks: ${what} failed`)
const unlockOf = (c: Context): string | null => {
  const v = c.req.header('x-rsc-unlock')
  return isUnlock(v) ? v : null
}
// Whether this connection is to the account that has the copy (as sameAccount in store.ts).
const fits = (l: Link, c: Copy): boolean => l.network === c.network && l.accountId === c.accountId && (c.network === 'bluesky' || l.server === c.server)
// Each server has a way back of its own, as in website-login-plugin.ts.
const serverId = (server: string): string => createHash('sha256').update(server).digest('hex').slice(0, 32)

// What writing, changing and deleting a post in the browser does to its copies. Never throws.
export function createPostCopies(networks?: NetworkRouteDeps) {
  const { store, on } = networks ?? {}

  // Opened at the last moment, only for these networks, and only for the worker.
  function sessions(c: Context, wanted: Network[]): Session[] {
    const unlock = unlockOf(c), { id } = c.get('coreUser')
    return unlock ? wanted.flatMap((n) => store!.openSession(id, n, unlock) ?? []) : []
  }
  const there = (postId: string): Network[] => store!.copiesOf(postId).filter((x) => x.state === 'sent').map((x) => x.network)

  return {
    // Only for a post that is published. asked: `copies` as the form sent it.
    published(c: Context, postId: string, asked: unknown): void {
      const unlock = unlockOf(c), { id } = c.get('coreUser')
      const { to, form, member } = Object(asked) as Record<string, unknown>
      // Another member: the account was changed after the form was opened.
      if (!store || !on || !unlock || c.get('sessionIsAnonymous') !== false || member !== id || !Array.isArray(to) || !isString(form, 1, 64)) return
      try {
        const wanted = NETWORKS.filter((n) => to.includes(n))
        store.tick(id, browserOf(unlock, id), wanted)
        on.worker.sendCopies(postId, form, sessions(c, wanted))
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

export function mountNetworkRoutes(app: Hono, { service, authed, limit, networks: { store, on } }: {
  service: Service
  authed: MiddlewareHandler
  limit: MiddlewareHandler
  networks: NetworkRouteDeps
}): void {
  const member = [authed, registeredOnly()] as const
  const approved: MiddlewareHandler = async (c, next) => (service.people.isVisible(c.get('coreUser').id) ? next() : c.json(NOT_YET, 403))
  const safely = (what: string, work: (c: Context) => Response | Promise<Response>) => async (c: Context): Promise<Response> => {
    try {
      return await work(c)
    } catch (err) {
      if (err instanceof MastodonLoginError || err instanceof BlueskyLoginError) return c.json({ error: err.code }, 400)
      failed(what)
      return c.json({ error: 'internal error' }, 500)
    }
  }
  const browser = (c: Context): string => {
    const unlock = unlockOf(c)
    return unlock ? browserOf(unlock, c.get('coreUser').id) : ''
  }
  const linksHere = (c: Context): Link[] => store.mine(c.get('coreUser').id, browser(c))
  const textOf = (post: Post): string => cut(plaintext(renderPostHtml({ content: post.content, contentMarkdown: post.contentMarkdown, source: 'local' })), 100)

  app.get('/me/networks', ...member, safely('reading the connections', async (c) => {
    const { id } = c.get('coreUser')
    const here = linksHere(c), others = store.elsewhere(id, browser(c))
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

  if (!on) return
  const { publicUrl, mastodon, bluesky, worker } = on
  const starts = fixedWindow(HOUR_MS, STARTS_PER_HOUR)
  const TOO_MANY = { error: 'too-many' }
  // Logins at Mastodon on their way, by their state. They hold secrets: only in memory.
  const logins = new Map<string, { memberId: string; login: MastodonPending }>()

  // For web's page of that name, which Bluesky reads: no session.
  app.get('/bluesky-client.json', (c) => c.json(bluesky.clientMetadata()))

  app.post('/me/networks/mastodon/start', ...member, approved, jsonWrite, safely('connecting to Mastodon', async (c) => {
    const { id } = c.get('coreUser')
    const server = mastodonServer((await readJsonBody(c))?.server)
    if (server === null) return c.json({ error: 'address' }, 400)
    if (!starts.take(id)) return c.json(TOO_MANY, 429)
    const login = await mastodon.begin(server, `${publicUrl}/connect/mastodon/${serverId(server)}`)
    for (const state of logins.keys()) if (logins.size >= MAX_WAITING) logins.delete(state)
    logins.set(login.state, { memberId: id, login })
    setTimeout(() => logins.delete(login.state), WAIT_MS).unref()
    return c.json({ url: login.url, state: login.state })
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
  async function keep(c: Context, unlock: string, network: Network, { account, keys }: { account: Pick<Link, 'accountId' | 'address' | 'server' | 'limit'>; keys: Sealed }): Promise<Response> {
    const { id } = c.get('coreUser')
    const link = { ...account, memberId: id, network }
    let kept = false
    try {
      kept = store.put(unlock, link, keys)
    } finally {
      if (!kept) await on![network].signOut({ link: { ...link, browser: browserOf(unlock, id), ticked: false }, keys, save: () => {}, over: () => {} })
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
    if (!unlock || !found || found.memberId !== c.get('coreUser').id) return c.json({ error: 'expired' }, 400)
    logins.delete(found.login.state)
    if (server !== serverId(found.login.server) || !isString(code, 1, 4096)) return c.json({ error: 'refused' }, 400)
    return keep(c, unlock, 'mastodon', await mastodon.finish(found.login, code))
  }))

  app.post('/me/networks/bluesky/finish', ...member, approved, jsonWrite, safely('connecting to Bluesky', async (c) => {
    const { params, state } = await readJsonBody(c) ?? {}
    const unlock = unlockOf(c)
    if (!unlock || !isString(params, 1, 8192) || !isString(state, 1, 100)) return c.json({ error: 'expired' }, 400)
    return keep(c, unlock, 'bluesky', await bluesky.finish(new URLSearchParams(params), markOf(c.get('coreUser').id, state)))
  }))

  app.delete('/me/networks/:network', ...member, safely('disconnecting', async (c) => {
    const network = NETWORKS.find((n) => n === c.req.param('network'))
    if (!network) return c.json({ error: 'unknown network' }, 404)
    const { id } = c.get('coreUser'), unlock = unlockOf(c)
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
    const unlock = unlockOf(c)
    const session = unlock && store.openSession(id, network, unlock)
    if (!session || !fits(session.link, copy)) return c.json({ error: 'not-connected' }, 409)
    if (what === 'again') return worker.tryAgain(postId, session) ? c.json({ ok: true }) : nothing()
    const left = await worker.removeCopies(postId, [session])
    return left.some((x) => x.network === network) ? c.json({ error: 'still-there' }, 409) : c.json({ ok: true })
  }))
}
