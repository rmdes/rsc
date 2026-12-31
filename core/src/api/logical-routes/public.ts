import type { Hono, Context } from 'hono'
import { setImmediate as breathe } from 'node:timers/promises'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'
import { fixedWindow } from '../../fixed-window.ts'
import type { EventBus } from '../../domain/bus.ts'
import type { LogicalStreamSource, LogicalV2StreamEvent } from '../../logical/runtime.ts'
import type { ReadTx } from '../../logical/database.ts'
import type { ProjectionViewer, LogicalItemDto } from '../../logical/types.ts'
import type { FeedContext } from '../../domain/feed.ts'
import { itemContentFields } from '../../domain/feed.ts'
import { isBareLike } from '../../logical/acts.ts'
import { saysNothing } from '../../logical/projector.ts'
import { MODEL, NEUTRAL_404 } from './shared.ts'

// =============================================================================
// v2 reserved-handle lookup (V4 spec §3.5) — Task 8
// =============================================================================
// Mounted by server.ts beside the stream route (both need composition pieces
// app.ts does not carry), unconditionally.
//
// Web asks this before rendering /u/:handle: a legacy remote handle converted
// from a single_publisher source is permanently reserved at conversion and
// redirects to its publisher page — an aggregate source's handle is never
// reserved, so /u/:handle just 404s for it as always. The reservation relation
// has NO foreign keys and outlives source removal and purge
// (schema.ts), so a hit here does NOT promise the publisher still exists —
// after a purge the redirect still fires and /p/:publisherId 404s through the
// ordinary not-found path (spec WP5). No post-purge branch exists, here or in web.
export function mountLogicalHandleRoute(app: Hono, deps: { raw: ReadTx; movedTo: (handle: string) => string | null }): void {
  app.get('/handles/:handle', (c) => {
    const handle = (c.req.param('handle') ?? '').toLowerCase()
    // ponytail: one indexed primary-key lookup — no snapshot needed for a single
    // statement, and the reservation is immutable once written.
    const row = deps.raw.prepare(`SELECT publisher_id FROM handle_reservations_v2 WHERE handle = ?`).get(handle) as { publisher_id: string } | undefined
    // A member who changed their name: web forwards to the new page.
    const movedTo = row ? null : deps.movedTo(handle)
    if (movedTo) return c.json({ movedTo })
    if (!row) return c.json(NEUTRAL_404, 404)
    return c.json({ model: MODEL, handle, reserved: true, publisherId: row.publisher_id })
  })
}

// =============================================================================
// v2 durable SSE transport (spec §5.3-5.5) — Task 10
// =============================================================================
// GET /stream, mounted by server.ts. The journal — never the in-memory bus — is the event
// authority (spec §5.4): the bus supplies only coalesced wake-up sequence hints;
// every frame is projected from the durable journal under CURRENT policy.

export interface LogicalStreamDeps {
  source: LogicalStreamSource
  bus: EventBus
  resolveViewer: (c: Context) => Promise<ProjectionViewer>
  pollMs?: number
  heartbeatMs?: number
}

const RESET_DATA = JSON.stringify({ model: 'logical-v2', kind: 'reset' })
const STREAM_BATCH = 200

// Follows the journal until the client leaves or has to start again (a stored reset, a
// generation change, or an unsafe reconstruction). `frame` null: nothing to send.
async function follow(stream: SSEStreamingApi, deps: { source: LogicalStreamSource; bus: EventBus; pollMs?: number; heartbeatMs?: number }, opts: {
  start: { kind?: 'serve' | 'reset'; afterSequence: number; generation: number }
  viewer: ProjectionViewer
  reset: string
  frame: (event: LogicalV2StreamEvent) => { event: string; data: string } | null
}): Promise<void> {
  const { source, bus, pollMs = 1000, heartbeatMs = 15000 } = deps
  const { start, viewer, reset, frame } = opts
  if (start.kind === 'reset') return stream.writeSSE({ event: 'reset', data: reset }) // synthesized: no invented id
  const { generation } = start
  let after = start.afterSequence

  // Register the wake-up listener BEFORE replay (spec §5.4): a live effect
  // landing during replay must not be lost. The hint is coalesced (highest
  // sequence wins) and is only a wake — the pump re-reads the durable journal.
  let hintHigh = 0
  const off = bus.onSequenceHint((s) => { hintHigh = Math.max(hintHigh, s) })

  // Drain the journal from `after` under current policy. Returns true when a
  // reset closed the run.
  const pump = async (): Promise<boolean> => {
    for (;;) {
      const b = source.batch({ afterSequence: after, generation, viewer, limit: STREAM_BATCH })
      for (const f of b.frames) {
        if (f.control === 'reset') {
          await stream.writeSSE({ event: 'reset', data: reset, ...(f.id ? { id: f.id } : {}) })
          return true
        }
        const out = frame(f.event)
        if (out) await stream.writeSSE({ ...out, id: f.id })
      }
      if (b.done) return true
      if (b.lastSequence <= after) return false // caught up
      after = b.lastSequence
      // One awaited MACROTASK between batches. `sequence = 0` is serveable against a
      // journal that is never pruned, and the firehose takes any cursor from anybody:
      // without this a full-history replay is synchronous reads back-to-back and starves
      // the event loop. `await writeSSE` does NOT help — promise continuations are
      // microtasks, which never reach the phase where incoming HTTP callbacks are queued.
      await breathe()
    }
  }

  // Not only when the client leaves: Hono calls onAbort for that alone, never at a reset.
  try {
    if (await pump()) return

    let lastHb = Date.now()
    while (!stream.aborted) {
      await stream.sleep(pollMs)
      if (stream.aborted) break
      const nowMs = Date.now()
      const heartbeatDue = nowMs - lastHb >= heartbeatMs
      // Heartbeats are SSE comments AND trigger DB catch-up (spec §5.4): the safety net
      // between hints, as the bus is never authority.
      if (heartbeatDue) { await stream.write(': hb\n\n'); lastHb = nowMs }
      if ((heartbeatDue || hintHigh > after) && (await pump())) return
    }
  } finally {
    off()
  }
}

// The opaque cursor comes in the Last-Event-ID header (the browser sets it on
// auto-reconnect and it takes precedence); the initial `?last=` query seeds it.
const cursorOf = (c: Context): string | null => (c.req.header('Last-Event-ID') ?? c.req.query('last')) || null

export function mountLogicalStreamRoute(app: Hono, deps: LogicalStreamDeps): void {
  app.get('/stream', (c) =>
    streamSSE(c, async (stream) => {
      const viewer = await deps.resolveViewer(c)
      await follow(stream, deps, {
        // A missing cursor is invalid → reset (Core never silently starts at current high water).
        start: deps.source.start(cursorOf(c)), viewer, reset: RESET_DATA,
        frame: (event) => ({ event: event.kind, data: JSON.stringify(event) }),
      })
    }),
  )
}

// =============================================================================
// Public firehose SSE (2026-08-01 design, phase 1) — GET /firehose/stream
// =============================================================================
// Public, anonymous, no key, no session lookup. Reuses the same
// durable-journal transport as /stream (source.start/source.batch, the bus's
// coalesced sequence hint) but hardcodes an anonymous viewer and reshapes
// every frame: only origin==='local' upserts are emitted, and content is
// rendered through the SAME safe-wire path /users/rss.xml already uses
// (itemContentFields) — never the raw internal DTO, which may carry
// unrendered markdown. A remove frame carries no origin info and is passed
// through unfiltered: a remove for an id whose upsert was filtered out is a
// harmless no-op for any consumer that never saw that id in the first place.

export interface PublicFirehoseDeps {
  source: LogicalStreamSource
  bus: EventBus
  feeds: FeedContext
  pollMs?: number
  heartbeatMs?: number
  maxConnectionsPerIp?: number
  maxConnectionsTotal?: number
  connectionRateWindowMs?: number
  maxConnectionsPerWindow?: number
}

const FIREHOSE_ANON: ProjectionViewer = { localAccountId: null }
const FIREHOSE_RESET = JSON.stringify({ model: 'firehose-v1', kind: 'reset' })

export function firehoseEntry(item: LogicalItemDto, feeds: FeedContext): Record<string, unknown> {
  const { description, sourceNs } = itemContentFields(item)
  const a = item.selectedAuthor
  const authorUrl = a.kind === 'local' ? (feeds.publicUrl ? `${feeds.publicUrl}/u/${a.handle}` : null) : a.canonicalFeedUrl
  return {
    model: 'firehose-v1',
    kind: 'upsert',
    id: item.id,
    title: item.title,
    content: description,
    // item.contentMarkdown only ever holds a REMOTE peer's captured markdown;
    // a local post's markdown lives in content and only surfaces here via
    // itemContentFields' sourceNs.markdown (the same value /users/rss.xml emits
    // as source:markdown).
    contentMarkdown: sourceNs?.markdown ?? null,
    url: item.permalink,
    publishedAt: item.publishedAt,
    author: { displayName: a.displayName, url: authorUrl },
    inReplyTo: item.inReplyToRef,
  }
}

export function mountPublicFirehoseRoute(app: Hono, deps: PublicFirehoseDeps): void {
  const { source, feeds } = deps
  const maxPerIp = deps.maxConnectionsPerIp ?? 5
  // A per-IP cap alone bounds nothing: addresses are free, so N attackers get
  // N*5 streams. This endpoint is anonymous, so the GLOBAL ceiling is the one
  // that actually protects the process.
  const maxGlobal = deps.maxConnectionsTotal ?? 50
  // ponytail: single-process in-memory counters, reset on every deploy/restart.
  // Both live prod paths (compose.prod.yaml, Cloudron package) run one Node
  // process per instance today, so this is an accepted, named ceiling — would
  // need a shared store (e.g. Redis) if an instance ever ran multiple replicas
  // behind a load balancer.
  const ipCounts = new Map<string, number>()
  let totalConnections = 0

  // Separate from ipCounts/totalConnections above (which bound CONCURRENT
  // connections): those alone don't stop an attacker who opens and closes
  // connections rapidly, each one still triggering a full journal-replay
  // pump before releasing. This bounds connection ATTEMPTS per IP over a
  // fixed window.
  const attempts = fixedWindow(deps.connectionRateWindowMs ?? 60_000, deps.maxConnectionsPerWindow ?? 20)

  app.get('/firehose/stream', (c) => {
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    if (!attempts.take(ip)) return c.json({ error: 'too many connection attempts, slow down' }, 429)
    if (totalConnections >= maxGlobal) return c.json({ error: 'firehose at capacity' }, 429)
    {
      const current = ipCounts.get(ip) ?? 0
      if (current >= maxPerIp) return c.json({ error: 'too many connections from this address' }, 429)
      ipCounts.set(ip, current + 1)
    }
    totalConnections++
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      totalConnections--
      const n = (ipCounts.get(ip) ?? 1) - 1
      if (n <= 0) ipCounts.delete(ip)
      else ipCounts.set(ip, n)
    }

    return streamSSE(c, async (stream) => {
      stream.onAbort(release)
      try {
        const cursor = cursorOf(c)
        await follow(stream, deps, {
          // No cursor at all is the NORMAL case here (a fresh curl/EventSource
          // client has nothing to send yet) — unlike /stream, which always has an
          // SSR-derived cursor. Start tailing from now instead of
          // reset-and-closing a client that never had a cursor to send.
          start: cursor ? source.start(cursor) : source.current(), viewer: FIREHOSE_ANON, reset: FIREHOSE_RESET,
          frame: (event) => {
            // No origin check on a remove: it carries only an opaque id, so passing it
            // through unfiltered is safe — one for an id whose upsert was filtered out
            // is a harmless no-op for any consumer that never saw that id.
            if (event.kind === 'remove') return { event: 'remove', data: JSON.stringify({ model: 'firehose-v1', kind: 'remove', id: event.logicalItemId }) }
            return event.kind === 'upsert' && event.item.origin === 'local' && !isBareLike(event.item.act) && !saysNothing(event.item) ? { event: 'upsert', data: JSON.stringify(firehoseEntry(event.item, feeds)) } : null
          },
        })
      } finally {
        release()
      }
    })
  })
}
