import { createHmac, randomBytes } from 'node:crypto'
import type { Repository } from './repository.ts'
import type { Config } from '../config.ts'
import type { LogicalReader } from '../logical/store.ts'
import type { LocalPostEvent } from './bus.ts'
import { checkCallbackUrl } from './push-guard.ts'
import type { LookupFn } from './push-guard.ts'
import { feedUrls, firehoseUrl, renderRssFeed, renderJsonFeed, renderFirehoseRss, hubLinkUrl, feedChannel, feedLimit, injectReplyCounts, type FeedContext } from './feed.ts'
import type { PushProtocol, User } from './types.ts'

const PUSH_TIMEOUT_MS = 10_000

export interface Push {
  onLocalPost(e: LocalPostEvent): Promise<void>
}

export interface PushDeps {
  repo: Repository
  config: Config
  fetchFn?: typeof fetch
}

export const MAX_SUBS_PER_HOST = 20
export const MAX_SUBS_PER_TOPIC = 500
export const DEFAULT_LEASE_SECONDS = 864000 // 10 days
export const MAX_LEASE_SECONDS = 2592000 // 30 days
export const RSSCLOUD_LEASE_SECONDS = 90000 // 25 hours; subscribers re-register daily

export interface RegistrationResult { status: 202 | 400 | 404 | 429; error?: string }

// <cloud> carries no scheme; by convention port 443 means the origin is
// https (both sides derive the advertised port from their PUBLIC_URL).
export function cloudScheme(port: number): 'http' | 'https' {
  return port === 443 ? 'https' : 'http'
}

export type ResolvedTopic =
  | { kind: 'user'; user: User; format: 'xml' | 'json' }
  | { kind: 'firehose'; format: 'xml' }

// H3: exact string equality against re-minted URLs of known topics.
export async function resolveLocalTopic(repo: Repository, publicUrl: string, topic: string): Promise<ResolvedTopic | null> {
  if (topic === firehoseUrl(publicUrl)) return { kind: 'firehose', format: 'xml' }
  const m = /^.*\/users\/([a-z0-9-]{1,64})\/feed\.(xml|json)$/.exec(topic)
  if (!m) return null
  const [, handle, format] = m
  const minted = format === 'xml' ? feedUrls(publicUrl, handle).xml : feedUrls(publicUrl, handle).json
  if (topic !== minted) return null
  const user = await repo.getUserByHandle(handle)
  if (!user || user.kind !== 'local' || !repo.people.isVisible(user.id)) return null
  return { kind: 'user', user, format: format as 'xml' | 'json' }
}

async function verifyWebSub(deps: Required<Pick<PushDeps, 'repo'>> & { fetchFn: typeof fetch }, mode: 'subscribe' | 'unsubscribe', topic: string, callback: string, callbackHost: string, secret: string | null, leaseSeconds: number): Promise<void> {
  try {
    const url = new URL(callback)
    const challenge = randomBytes(16).toString('hex')
    url.searchParams.set('hub.mode', mode)
    url.searchParams.set('hub.topic', topic)
    url.searchParams.set('hub.challenge', challenge)
    if (mode === 'subscribe') url.searchParams.set('hub.lease_seconds', String(leaseSeconds)) // H7: omitted on unsubscribe
    const res = await deps.fetchFn(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) })
    if (!res.ok || (await res.text()) !== challenge) return // no state change
    if (mode === 'subscribe') {
      await deps.repo.upsertSubscription({
        id: crypto.randomUUID(),
        protocol: 'websub',
        topic,
        callback,
        callbackHost,
        secret,
        expiresAt: new Date(Date.now() + leaseSeconds * 1000).toISOString(),
        createdAt: new Date().toISOString(),
      })
    } else {
      await deps.repo.deleteSubscription('websub', topic, callback)
    }
  } catch (err) {
    console.error('websub verification failed:', err instanceof Error ? err.message : err)
  }
}

async function overCap(repo: Repository, protocol: PushProtocol, topic: string, callback: string, callbackHost: string): Promise<RegistrationResult | null> {
  const now = new Date().toISOString()
  // A renewal of an existing (protocol, topic, callback) upserts in place —
  // it cannot increase any count, so the caps must not block it (rssCloud
  // subscribers register again every day).
  if ((await repo.listActiveSubscriptions(topic, now)).some((s) => s.protocol === protocol && s.callback === callback)) return null
  if ((await repo.countActiveSubscriptions({ callbackHost }, now)) >= MAX_SUBS_PER_HOST) return { status: 429, error: 'too many subscriptions for this callback host' }
  if ((await repo.countActiveSubscriptions({ topic }, now)) >= MAX_SUBS_PER_TOPIC) return { status: 429, error: 'too many subscriptions for this topic' }
  return null
}

export async function handleWebSubRequest(deps: PushDeps & { lookupFn?: LookupFn }, form: Record<string, string>): Promise<RegistrationResult> {
  const { repo, config } = deps
  const fetchFn = deps.fetchFn ?? fetch
  const mode = form['hub.mode']
  if (mode !== 'subscribe' && mode !== 'unsubscribe') return { status: 400, error: 'hub.mode invalid' }
  if (!config.publicUrl) return { status: 404, error: 'push not configured' }
  const topic = form['hub.topic'] ?? ''
  if (!(await resolveLocalTopic(repo, config.publicUrl, topic))) return { status: 404, error: 'unknown topic' }
  const callback = form['hub.callback'] ?? ''
  const gate = await checkCallbackUrl(callback, deps.lookupFn)
  if (!gate.ok) return { status: 400, error: gate.reason }
  const secret = form['hub.secret'] ?? null
  if (secret !== null && Buffer.byteLength(secret) >= 200) return { status: 400, error: 'hub.secret too long' }
  const leaseSeconds = Math.min(Number(form['hub.lease_seconds']) > 0 ? Math.floor(Number(form['hub.lease_seconds'])) : DEFAULT_LEASE_SECONDS, MAX_LEASE_SECONDS)
  const refused = mode === 'subscribe' ? await overCap(repo, 'websub', topic, callback, gate.host) : null
  if (refused) return refused
  // 202 first, verification decides asynchronously (spec).
  void verifyWebSub({ repo, fetchFn }, mode, topic, callback, gate.host, secret, leaseSeconds)
  return { status: 202 }
}

export async function handleRssCloudRequest(deps: PushDeps & { lookupFn?: LookupFn }, form: Record<string, string>, requesterIp: string | null): Promise<RegistrationResult> {
  const { repo, config } = deps
  const fetchFn = deps.fetchFn ?? fetch
  if (!config.publicUrl) return { status: 404, error: 'push not configured' }
  if (form.protocol !== 'http-post') return { status: 400, error: 'only http-post is supported' }
  const topic = form.url1 ?? ''
  const resolved = await resolveLocalTopic(repo, config.publicUrl, topic)
  if (!resolved || resolved.format !== 'xml') return { status: 404, error: 'unknown topic' } // rssCloud is RSS-only
  const port = Number(form.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { status: 400, error: 'port invalid' }
  const path = form.path ?? ''
  if (!path.startsWith('/')) return { status: 400, error: 'path invalid' }
  const host = form.domain || requesterIp
  if (!host) return { status: 400, error: 'no domain and no requester address' }
  const callback = `${cloudScheme(port)}://${host}:${port}${path}`
  const gate = await checkCallbackUrl(callback, deps.lookupFn)
  if (!gate.ok) return { status: 400, error: gate.reason }
  const refused = await overCap(repo, 'rsscloud', topic, callback, gate.host)
  if (refused) return refused
  void verifyRssCloud({ repo, fetchFn }, topic, callback, gate.host)
  return { status: 202 }
}

// Deliberate deviation from rssCloud convention: EVERY registration is
// challenge-verified, including the no-domain path (spec H2 rule 1). A
// compliant subscriber answers; a coerced third-party server does not.
async function verifyRssCloud(deps: { repo: Repository; fetchFn: typeof fetch }, topic: string, callback: string, callbackHost: string): Promise<void> {
  try {
    const challenge = randomBytes(16).toString('hex')
    const url = new URL(callback)
    url.searchParams.set('url', topic)
    url.searchParams.set('challenge', challenge)
    const res = await deps.fetchFn(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) })
    if (!res.ok || !(await res.text()).includes(challenge)) return // rssCloud convention: body CONTAINS the challenge
    await deps.repo.upsertSubscription({
      id: crypto.randomUUID(),
      protocol: 'rsscloud',
      topic,
      callback,
      callbackHost,
      secret: null,
      expiresAt: new Date(Date.now() + RSSCLOUD_LEASE_SECONDS * 1000).toISOString(),
      createdAt: new Date().toISOString(),
    })
  } catch (err) {
    console.error('rsscloud verification failed:', err instanceof Error ? err.message : err)
  }
}

async function deliverOnce(fetchFn: typeof fetch, callback: string, body: string, headers: Record<string, string>): Promise<void> {
  // Best-effort: one attempt + one immediate retry, then drop (spec ceiling).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fetchFn(callback, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) })
      return
    } catch (err) {
      if (attempt === 1) console.error(`delivery to ${callback} dropped:`, err instanceof Error ? err.message : err)
    }
  }
}

async function publishPing(hubUrl: string, topic: string, fetchFn: typeof fetch): Promise<void> {
  // Intentionally allows default redirect: 'follow' — hubUrl is operator-configured,
  // not attacker-controlled like callback URLs in verification/delivery paths.
  await fetchFn(hubUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    // hub.url duplicates hub.topic for hub compatibility (websubhub.com et al).
    body: new URLSearchParams({ 'hub.mode': 'publish', 'hub.topic': topic, 'hub.url': topic }).toString(),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  })
}

export function createPush(deps: PushDeps & { store: LogicalReader; told?: FeedContext['told'] }): Push {
  const { repo, config, store, told } = deps
  const fetchFn = deps.fetchFn ?? fetch
  const subscribers = async (protocol: PushProtocol, topic: string) =>
    (await repo.listActiveSubscriptions(topic, new Date().toISOString())).filter((s) => s.protocol === protocol)

  return {
    // Seam contract (spec H4): this method NEVER rejects. It runs inside a
    // synchronous EventEmitter dispatch with no global rejection handler —
    // an escape here is process-fatal.
    // ponytail: N rapid posts = N regenerations × M subscribers, no
    // coalescing; debounce per topic when it matters.
    async onLocalPost(e: LocalPostEvent): Promise<void> {
      try {
        if (!config.publicUrl) return
        const pushEnabled = config.websub.mode !== 'off' || config.rssCloud
        if (!pushEnabled) return
        const { xml, json } = feedUrls(config.publicUrl, e.handle)
        const firehose = firehoseUrl(config.publicUrl)
        const everybodys = e.bareLike ? [] : [firehose]

        if (config.websub.mode === 'external') {
          for (const topic of [xml, json, ...everybodys]) {
            try {
              await publishPing(config.websub.hubUrl, topic, fetchFn)
            } catch (err) {
              console.error(`websub publish ping failed for ${topic}:`, err instanceof Error ? err.message : err)
            }
          }
        }

        if (config.websub.mode === 'self') {
          const ctx = { publicUrl: config.publicUrl, hubUrl: hubLinkUrl(config.websub, config.publicUrl), rssCloud: config.rssCloud, told }
          // The SAME projector calls and renderers as the pulled routes
          // (api/logical-routes/read.ts), so a fat-ping body is byte-equal to a
          // pull of the same topic (pinned by logical-feeds.test.ts "push == pull").
          const limit = await feedLimit(repo)
          const items = store.snapshot((tx) => tx.projectLocalActivity({ authorId: e.authorId, limit }))
          const channel = feedChannel(e.handle, items)
          const RSS = 'application/rss+xml; charset=utf-8'
          const feeds: [topic: string, contentType: string, render: () => string][] = [
            [xml, RSS, () => injectReplyCounts(renderRssFeed(channel, items, ctx), items, ctx)],
            [json, 'application/feed+json; charset=utf-8', () => renderJsonFeed(channel, items, ctx)],
            [firehose, RSS, () => {
              const recent = store.snapshot((tx) => tx.projectLocalActivity({ authorId: null, limit }))
              return injectReplyCounts(renderFirehoseRss(recent, ctx), recent, ctx)
            }],
          ]
          for (const [topic, contentType, render] of feeds) {
            if (e.bareLike && topic === firehose) continue
            const subs = await subscribers('websub', topic)
            if (subs.length === 0) continue
            // Rendered ONCE per topic per event; same body (and HMAC input) for every subscriber.
            const body = render()
            for (const sub of subs) {
              const headers: Record<string, string> = {
                'content-type': contentType,
                link: `<${topic}>; rel="self", <${ctx.hubUrl}>; rel="hub"`,
              }
              if (sub.secret) headers['x-hub-signature'] = 'sha256=' + createHmac('sha256', sub.secret).update(body).digest('hex')
              await deliverOnce(fetchFn, sub.callback, body, headers)
            }
          }
        }

        if (config.rssCloud) {
          for (const topic of [xml, ...everybodys]) {
            for (const sub of await subscribers('rsscloud', topic)) {
              // Thin ping: subscriber re-fetches the feed itself.
              await deliverOnce(fetchFn, sub.callback, new URLSearchParams({ url: topic }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
            }
          }
        }
      } catch (err) {
        console.error('push dispatch failed:', err instanceof Error ? err.message : err)
      }
    },
  }
}
