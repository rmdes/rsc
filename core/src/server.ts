import { serve } from '@hono/node-server'
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { loadConfig } from './config.ts'
import { createSqliteRepository } from './storage/sqlite.ts'
import { createEventBus } from './domain/bus.ts'
import { createService } from './domain/service.ts'
import { createApp } from './api/app.ts'
import { ownPictures } from './api/picture-routes.ts'
import { createProfileTools } from './api/profile-routes.ts'
import { mountLogicalStreamRoute, mountLogicalHandleRoute, mountPublicFirehoseRoute } from './api/logical-routes.ts'
import { createAuth } from './auth.ts'
import { createMailer } from './mail.ts'
import { hubLinkUrl } from './domain/feed.ts'
import { createPush, handleWebSubRequest, handleRssCloudRequest } from './domain/push.ts'
import { pushInEffective } from './logical/push.ts'
import { createPeerReader } from './domain/peer-people.ts'
import { createSourcePlane } from './domain/source-service.ts'
import { createCheckGate, createFeedChecker } from './domain/check-feed.ts'
import { createDatabaseContext } from './logical/database.ts'
import { createLogicalStore } from './logical/store.ts'
import { createAcquisition } from './logical/acquisition.ts'
import { createLogicalRuntime } from './logical/runtime.ts'
import { createShutdown } from './shutdown.ts'
import { onlyOne, sweepHousekeeping } from './housekeeping.ts'
import { mailReview } from './review-mail.ts'
import { createAppReader } from './apps/client.ts'
import { Apps } from './apps/store.ts'
import { createTold } from './conversations/told.ts'
import { createTeller } from './conversations/teller.ts'
import { ConversationStore } from './conversations/store.ts'
import { createConversationWorker } from './conversations/worker.ts'
import { APP_PAGE, createPageFetcher, FEED_ANSWER, HTML_BEGINNING, JSON_ANSWER } from './domain/fetch-page.ts'
import { readPageApp, readPageCard, readPageEndpoint, readPageLogin, readPageResponse } from './domain/read-page.ts'
import { createCards } from './cards/cards.ts'
import { createPhotoLoader } from './cards/photo.ts'
import { createLinkCardWorker, createLinkReader } from './link-cards/worker.ts'
import { createAnswers } from './networks/answers.ts'
import { blueskyClientKey, createBluesky } from './networks/bluesky.ts'
import { createMastodon } from './networks/mastodon.ts'
import { createOut } from './networks/out.ts'
import { NetworkStore } from './networks/store.ts'
import { createSite } from './networks/site.ts'
import { createWebsiteClient } from './domain/website-login.ts'
import { createNetworkWorker } from './networks/worker.ts'
import { siteOf } from './webmentions/rules.ts'
import { createSender } from './webmentions/send.ts'
import { WebmentionStore } from './webmentions/store.ts'
import { createWebmentionWorker } from './webmentions/worker.ts'

const config = loadConfig()

if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true })

const repo = await createSqliteRepository(config.dbPath)
const bus = createEventBus()

// The runtime composition (spec §5.6/§7.1). Unconditional since the v1 retirement:
// build the logical store, acquisition engine, and the runtime — whose ONE
// pre-listen activation transaction runs (and completes) via `await runtime.ready`
// BEFORE this process serves any request; a failed activation rejects that promise
// and fails startup.
const db = createDatabaseContext(repo.raw)
const logicalStore = createLogicalStore(db, { publicUrl: config.publicUrl })
const acquisition = createAcquisition({ db, getSetting: (key) => repo.getSetting(key) })
const runtime = createLogicalRuntime({
  db,
  store: logicalStore,
  acquisition,
  config,
  notify: (sequence) => bus.emitSequenceHint(sequence),
  getSetting: (key) => repo.getSetting(key),
})
await runtime.ready

const service = createService(repo, bus, config.publicUrl, logicalStore)
const mailer = createMailer(config.smtpUrl, config.mailFrom)
const auth = createAuth({ sqlite: repo.raw, users: repo, secret: config.authSecret, webOrigin: config.webOrigin, anonTtlDays: config.anonTtlDays, mailer, authOpenApi: config.authOpenApi, adminEmails: config.adminEmails })
const webmentions = new WebmentionStore(repo.raw)
const networkStore = new NetworkStore(repo.raw)
const told = createTold({
  webmentions: config.publicUrl ? webmentions : null,
  networks: networkStore,
  permalinkOf: (id) => (repo.raw.prepare(`SELECT url FROM posts WHERE id = ?`).pluck().get(id) as string | null | undefined) ?? null,
  repliesByFeed: (ids) => logicalStore.snapshot((tx) => tx.repliesByFeed(ids)),
})
const push = createPush({ repo, config, store: logicalStore, told })
if (config.pushIn && !config.publicUrl) console.log('push-in inactive: no public URL')
const peerReader = createPeerReader({ db, publicUrl: config.publicUrl, isTombstoned: (url) => logicalStore.isTombstoned(url) })
const readPeers = (): void => void peerReader.readAll().catch((err) => console.error('people of connected sites failed:', err instanceof Error ? err.message : err))
// The source-control plane, through the ONE composition helper — it takes the
// logical store (V3 Task 7) as a REQUIRED argument, so the tombstone guard cannot
// be silently dropped from subscribe/OPML/establishFederation again.
const checker = createFeedChecker({ isRefused: (url) => logicalStore.isTombstoned(url) || repo.sources.sourceAt(url)?.subscribable === false })
const sources = createSourcePlane(repo, config.publicUrl, logicalStore, readPeers, { check: checker, gate: createCheckGate() })
const feeds = { publicUrl: config.publicUrl, hubUrl: hubLinkUrl(config.websub, config.publicUrl), rssCloud: config.rssCloud, told }
const profiles = createProfileTools({ profiles: repo.profiles, isTombstoned: (url) => logicalStore.isTombstoned(url), publicUrl: config.publicUrl })
const webmentionWorker = config.publicUrl
  ? createWebmentionWorker({
      store: webmentions,
      publicUrl: config.publicUrl,
      // Not the feeds' list of removed sources: webmentions have their own rules.
      fetchPage: createPageFetcher({ isTombstoned: () => false }),
      readPageResponse,
      notify: createSender({ readPageEndpoint }),
    })
  : null
// Never this site either, on no redirect: a feed's author chooses the address.
const ownSite = config.publicUrl && siteOf(config.publicUrl)
const outside = { isTombstoned: (url: string): boolean => siteOf(url) === ownSite || logicalStore.isTombstoned(url) }
const itemOf = (id: string) => logicalStore.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
const linkPages = {
  publicUrl: config.publicUrl,
  fetchPage: createPageFetcher(outside, HTML_BEGINNING),
  fetchJson: createPageFetcher(outside, JSON_ANSWER),
  readCard: readPageCard,
}
const linkCardWorker = createLinkCardWorker({ store: repo.linkCards, itemOf, ...linkPages })
const conversations = new ConversationStore(repo.raw)
const conversationWorker = createConversationWorker({ store: conversations, fetchFeed: createPageFetcher(outside, FEED_ANSWER) })
const cards = createCards({ loadPhoto: ownPictures(service, config.publicUrl, createPhotoLoader({ isTombstoned: (url) => logicalStore.isTombstoned(url) })) })

// Copies on other networks. They need an address the networks and the members can come back to.
networkStore.restart()
async function startNetworks(publicUrl: string) {
  let clientKey = await repo.getSetting('bluesky_client_key')
  if (!clientKey) await repo.setSetting('bluesky_client_key', clientKey = blueskyClientKey())
  const mastodon = createMastodon(), bluesky = createBluesky({ publicUrl, clientKey }), site = createSite({ publicUrl, website: createWebsiteClient({ readPageLogin }) })
  const worker = createNetworkWorker({
    store: networkStore,
    clients: { mastodon, bluesky, site },
    answers: createAnswers(),
    out: createOut({
      raw: repo.raw, publicUrl, itemOf, copiesOf: (ids) => networkStore.of(ids), readLink: createLinkReader(linkPages), loadPhoto: createPhotoLoader(outside),
      cards, siteName: async () => (await repo.getSetting('site_name')) || DEFAULT_SITE_NAME,
    }),
  })
  return { mastodon, bluesky, site, worker }
}
const networks = config.publicUrl ? await startNetworks(config.publicUrl) : null
const app = createApp({
  service,
  cards,
  profiles,
  webmentions: { store: webmentions, publicUrl: config.publicUrl, wake: () => void webmentionWorker?.runDue() },
  networks: { store: networkStore, on: networks && config.publicUrl ? { publicUrl: config.publicUrl, ...networks } : null },
  conversations,
  apps: { apps: new Apps(repo.raw, networkStore.devices), readApp: createAppReader({ fetchPage: createPageFetcher(outside, APP_PAGE), readPage: readPageApp }) },
  token: config.token,
  adminEmails: config.adminEmails,
  auth,
  users: repo,
  mailEnabled: config.mailEnabled,
  feeds,
  websub: config.websub.mode,
  pushIn: config.pushIn,
  pollSeconds: config.pollSeconds,
  sources,
  logical: { store: logicalStore, acquisition: runtime.acquisition },
  pushApi:
    config.websub.mode === 'self' || config.rssCloud
      ? {
          ...(config.websub.mode === 'self' ? { websub: (form: Record<string, string>) => handleWebSubRequest({ repo, config }, form) } : {}),
          ...(config.rssCloud ? { rsscloud: (form: Record<string, string>, ip: string | null) => handleRssCloudRequest({ repo, config }, form, ip) } : {}),
        }
      : undefined,
  // The four public callback ROUTES (V4 §1.4, Caddyfile exposure unchanged) now
  // dispatch to the logical push lifecycle only.
  pushInApi: !pushInEffective(config)
    ? undefined
    : {
        websubVerify: (token: string, query: Record<string, string>) => runtime.push.websubVerify(token, query),
        websubDeliver: (token: string, body: string, signature: string | null) => runtime.push.websubDeliver(token, body, signature),
        rsscloudChallenge: (url: string, challenge: string) => runtime.push.rsscloudChallenge(url, challenge),
        rsscloudPing: (url: string) => runtime.push.rsscloudPing(url),
      },
})

// The durable v2 SSE transport (spec §5.3).
// The reserved-handle lookup web's /u/:handle asks before rendering (V4 §3.5).
mountLogicalHandleRoute(app, { raw: repo.raw, movedTo: (handle) => repo.people.movedTo(handle) })
mountLogicalStreamRoute(app, {
  source: runtime.streamSource,
  bus,
  resolveViewer: async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    const u = session ? await repo.getUserByAuthUserId(session.user.id) : null
    return { localAccountId: u ? u.id : null }
  },
})
mountPublicFirehoseRoute(app, { source: runtime.streamSource, bus, feeds })
// Local mutations still emit an after-commit hint so the stream catches up before
// its heartbeat (spec §7.4); reads the coalesced high water once.
bus.onNewPost(() => { bus.emitSequenceHint(logicalStore.snapshot((tx) => tx.getJournalMetadata().highWaterSeq)) })

// A local post's after-commit notification drives outbound WebSub/rssCloud
// publishing. H4 seam: onLocalPost never rejects; void is safe here by contract.
bus.onNewPost((e) => { void push.onLocalPost(e) })
const teller = createTeller({ raw: repo.raw, told, push: push.onLocalPost })
// Whoever wrote it is looking at it now. runDue never rejects.
bus.onNewPost(() => { void linkCardWorker.runDue() })

let sweepTimer: NodeJS.Timeout
async function sweepLoop() {
  try {
    const { anonSwept, unverifiedSwept, deadSourcesSwept } = await sweepHousekeeping(repo, config, logicalStore, webmentions, repo.pageCards, repo.pictures)
    if (anonSwept > 0) console.log(`swept ${anonSwept} abandoned anonymous account(s)`)
    if (unverifiedSwept > 0) console.log(`swept ${unverifiedSwept} never-verified account(s)`)
    // This one DELETES source rows and their evidence, so it is never silent.
    if (deadSourcesSwept > 0) console.log(`swept ${deadSourcesSwept} source(s) whose feed has never resolved`)
  } catch (err) {
    console.error('housekeeping sweep failed:', err instanceof Error ? err.message : err)
  }
  try {
    await mailReview({ people: repo.people, settings: repo, mailer, adminEmails: config.adminEmails, webOrigin: config.webOrigin, now: Date.now() })
  } catch (err) {
    console.error('review mail failed:', err instanceof Error ? err.message : err)
  }
  sweepTimer = setTimeout(sweepLoop, 3600_000) // ponytail: fixed hourly cadence; config knob only if an operator ever asks
}
sweepTimer = setTimeout(sweepLoop, 3600_000)
// On a timer of its own: it can take 15 minutes, and verified marks end only here, also in
// an hour when the housekeeping above fails or hangs. A minute over the hour: the limit on
// checks counts per hour, and must have started afresh.
const linkTimer = setInterval(onlyOne('link sweep', () => profiles.checker.sweep()), 3660_000)

webmentionWorker?.start()
linkCardWorker.start()
conversationWorker.start()
if (config.publicUrl) teller.start()
networks?.worker.start()

const server = serve({ fetch: app.fetch, port: config.port })
console.log(`rsc core listening on :${config.port}`)
readPeers()
const peerTimer = setInterval(readPeers, 3660_000)

const handler = createShutdown({ server, repo, stopLoops: () => { clearTimeout(sweepTimer); clearInterval(linkTimer); clearInterval(peerTimer); void webmentionWorker?.stop(); void linkCardWorker.stop(); void conversationWorker.stop(); teller.stop(); void networks?.worker.stop(); void runtime.stop() } })
process.once('SIGTERM', () => handler('SIGTERM'))
process.once('SIGINT', () => handler('SIGINT'))
