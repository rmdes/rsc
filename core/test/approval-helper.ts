import { vi } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createCheckGate, createFeedChecker } from '../src/domain/check-feed.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { createApp } from '../src/api/app.ts'
import { ConversationStore } from '../src/conversations/store.ts'
import { createTold } from '../src/conversations/told.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { WebmentionStore } from '../src/webmentions/store.ts'
import type { WebmentionRouteDeps } from '../src/webmentions/routes.ts'
import type { NetworkRouteDeps } from '../src/networks/routes.ts'
import type { Cards } from '../src/cards/cards.ts'
import type { WebsiteClient } from '../src/domain/website-login.ts'
import type { ProfileTools } from '../src/api/profile-routes.ts'
import { makeAuth, fakeMailer, uniqueIp, registeredSession, anonSession } from './auth-helper.ts'

export const PUB = 'https://rsc.test'
// The web outside: an address that is not in it answers 404; a function may throw or never answer.
export type FakeWeb = Record<string, string | (() => Response | Promise<Response>)>
// With `web`, an address is read before anybody subscribes to it, as on a real site.
export async function makeTestApp({ publicUrl = PUB, web, ...over }: { web?: FakeWeb; cards?: Cards; profiles?: ProfileTools; publicUrl?: string | null; webmentions?: Partial<WebmentionRouteDeps>; networks?: NetworkRouteDeps; website?: WebsiteClient } = {}) {
  const repo = await createSqliteRepository(':memory:')
  const bus = createEventBus()
  const db = createDatabaseContext(repo.raw)
  const store = createLogicalStore(db, { publicUrl })
  const service = createService(repo, bus, publicUrl, store)
  const { sent, mailer } = fakeMailer()
  const adminEmails = new Set(['boss@x.test'])
  const auth = makeAuth(repo, mailer, false, adminEmails, over.website)
  const webmentions: WebmentionRouteDeps = { store: new WebmentionStore(repo.raw), publicUrl, wake: () => {}, ...over.webmentions }
  const fetchFn = vi.fn(async (u: string | URL | Request, _init?: RequestInit) => {
    const a = web?.[String(u)]
    return a === undefined ? new Response('<html><body><p>no</p></body></html>', { status: 404 }) : typeof a === 'string' ? new Response(a) : a()
  })
  const lookupFn = vi.fn(async (host: string) => {
    if (host === 'nowhere.test') throw new Error('ENOTFOUND')
    return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
  })
  const isRefused = (url: string) => store.isTombstoned(url) || repo.sources.sourceAt(url)?.subscribable === false
  const sourceService = web
    ? createSourceService(repo, publicUrl, lookupFn, (url) => store.isTombstoned(url), undefined, { check: createFeedChecker({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isRefused }), gate: createCheckGate() })
    : createSourceService(repo, publicUrl)
  const conversations = new ConversationStore(repo.raw)
  const told = createTold({ webmentions: webmentions.store, networks: new NetworkStore(repo.raw), permalinkOf: (id) => (repo.raw.prepare(`SELECT url FROM posts WHERE id = ?`).pluck().get(id) as string | undefined) ?? null, repliesByFeed: (ids) => store.snapshot((tx) => tx.repliesByFeed(ids)) })
  const app = createApp({
    service, token: 'secret', auth, users: repo, adminEmails,
    feeds: { publicUrl, hubUrl: null, rssCloud: false, told },
    conversations,
    sources: { service: sourceService, repo: repo.sources },
    logical: { store, acquisition: createAcquisition({ db }) },
    ...over,
    webmentions,
  })
  const send = (method: string, path: string, cookie = '', body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const me = async (cookie: string) => (await (await send('GET', '/me', cookie)).json()) as { user: { id: string; handle: string; displayName: string }; isWaiting: boolean }
  return {
    app, repo, bus, db, store, service, auth, sent, mailer, send, me, fetchFn, lookupFn, webmentions: webmentions.store, conversations, told,
    guest: () => anonSession(app),
    register: (email: string) => registeredSession(app, email, repo),
    admin: () => registeredSession(app, 'boss@x.test', repo),
  }
}

// The item with this link of a feed of its own, through the real fetch and reconciliation.
export async function feedItem({ repo, db, store }: Pick<Awaited<ReturnType<typeof makeTestApp>>, 'repo' | 'db' | 'store'>, feedUrl: string, link: string): Promise<string> {
  const lookupFn = async () => [{ address: '93.184.216.34' }]
  const fetchFn = (async () => new Response(`<rss version="2.0"><channel><title>T</title><item><guid isPermaLink="false">${link}</guid><link>${link}</link><description>${link}</description></item></channel></rss>`)) as unknown as typeof fetch
  const now = () => new Date().toISOString()
  repo.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`,
  ).run(feedUrl, feedUrl, now())
  const run = await createAcquisition({ db, lookupFn, fetchFn }).acquireSource(feedUrl, { kind: 'scheduled' }, undefined)
  if (!('outcome' in run) || run.outcome !== 'parsed') throw new Error(`feed not read: ${JSON.stringify(run)}`)
  const { runVerificationBatch } = createVerificationRunner({ db, store, lookupFn, fetchFn })
  await drainReconciliationAsync({ store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  const { timeline } = store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null } }))
  return timeline.find((i) => i.permalink === link)!.id
}
