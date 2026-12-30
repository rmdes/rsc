import { parseOpml } from 'feedsmith'
import type { User, OwnerFollowingView, PublicFollowingEntry, AttributionMode, AuditCategory, SourceTransitionResult } from './types.ts'
import type { Repository } from './repository.ts'
import type { SourceRepository, Refusal, SubscribeResult, ImportSourcesResult, UnsubscribeResult, EstablishFederationResult, SourceTransitionAction } from './source-repository.ts'
import { fingerprintRequest } from './source-repository.ts'
import { localHandleForUrl } from './opml.ts'
import { normalizeSourceUrl } from './source-url.ts'
import { checkCallbackUrl } from './push-guard.ts'
import type { LookupFn } from './push-guard.ts'
import { typedAddress } from './fetch-page.ts'
import type { CheckGate, FeedCheck, FeedChecker, FeedChoice } from './check-feed.ts'

// What the source plane actually needs from the repository: two reads, plus the
// source store itself. Narrower than `Repository & SourceRepository`, which made
// the two persistence concerns look like one.
export type SourceStore = Pick<Repository, 'getSetting' | 'getUserByHandle' | 'people'> & { sources: SourceRepository }

const OPERATION = 'subscribe'
const IMPORT_OPERATION = 'import-opml'
const UNSUBSCRIBE_OPERATION = 'unsubscribe'
// Pinned verbatim (rev 5, review Finding 4): V4 §6 adopts the same fingerprint
// for the deferred ops route, so the literal must not drift.
const FEDERATION_OPERATION = 'federation'
const MAX_IMPORT_OUTLINES = 1000 // mirrors opml.ts's MAX_OUTLINES (H5)
// Mirrors the existing POST /me/follows/opml body-size limit (api/app.ts) —
// this service is callable directly (not only via that HTTP route), so it
// bounds itself rather than trusting a caller to have enforced it already.
const MAX_IMPORT_BYTES = 1024 * 1024

interface ImportOutline { text?: string; title?: string; xmlUrl?: string; outlines?: ImportOutline[] }

function flattenOutlines(outlines: ImportOutline[] | undefined, out: ImportOutline[]): void {
  for (const o of outlines ?? []) {
    if (typeof o.xmlUrl === 'string') out.push(o)
    if (o.outlines) flattenOutlines(o.outlines, out) // folders are structure, not feeds
  }
}

// The XML that gets parsed AND fingerprinted — never the caller's raw input
// beyond this cap (Task 4 brief: "the XML that is fingerprinted is the
// bounded XML").
function boundXml(xml: string): string {
  const buf = Buffer.from(xml, 'utf8')
  return buf.length > MAX_IMPORT_BYTES ? buf.subarray(0, MAX_IMPORT_BYTES).toString('utf8') : xml
}

// Reads an address before it is saved (check-feed.ts). Without these nothing is checked.
export interface FeedCheckTools { check: FeedChecker; gate: CheckGate }

export interface SourceService {
  // `check: false` saves the address unread: somebody chose it from a list, or insists.
  subscribeByUrl(owner: User, url: string, commandId: string, opts?: { check?: boolean }): Promise<SubscribeResult>
  // Null: go on and connect. An address RSC already knows gets the answer connecting gives.
  checkInstance(userId: string, url: string): Promise<Refusal | null>
  // Reads a followed feed that brings nothing: it works, or this is what its site offers.
  findAgain(ownerId: string, sourceId: string): Promise<Refusal | { kind: 'works' | 'waiting' | 'unknown' }>
  importOpml(owner: User, xml: string, commandId: string): Promise<ImportSourcesResult | { kind: 'conflict' | 'waiting' }>
  ownerFollowing(ownerId: string): Promise<OwnerFollowingView>
  publicFollowing(ownerId: string): Promise<PublicFollowingEntry[]>
  unsubscribe(ownerId: string, sourceId: string, commandId: string): Promise<UnsubscribeResult>
  establishFederation(input: {
    url: string
    attributionMode: AttributionMode
    category: AuditCategory
    note: string | null
    commandId: string
    actorId: string
    // Widened with the audit vocabulary (V4 §6): the ops-token federation route
    // ledgers as 'operator_token' under scope 'ops'. Same method, same
    // transition — no second code path.
    actorKind: 'administrator' | 'operator_token'
  }): Promise<EstablishFederationResult>
  transition(input: {
    sourceId: string
    action: SourceTransitionAction
    category: AuditCategory | null
    note: string | null
    attributionMode?: AttributionMode
    commandId: string
    actorId: string
    actorKind: 'administrator' | 'system'
  }): Promise<SourceTransitionResult>
}

// The ONE production composition of the v2 source-control plane (server.ts).
// The `logicalStore` argument is REQUIRED (never optional) so a caller cannot
// silently drop the tombstone guard the way server.ts once did — omitting the
// argument is a type error, and logical-tombstones.test.ts pins the wiring, not
// just the seam. server.ts always passes a real store now; only tests pass
// `undefined` deliberately, to exercise the no-tombstone-consultation path.
export function createSourcePlane(
  repo: SourceStore,
  publicUrl: string | null,
  logicalStore: { isTombstoned(url: string): boolean } | undefined,
  onConnected?: () => void,
  tools?: FeedCheckTools,
): { service: SourceService; repo: SourceRepository } {
  return { service: createSourceService(repo, publicUrl, undefined, logicalStore && ((url) => logicalStore.isTombstoned(url)), onConnected, tools), repo: repo.sources }
}

// SourceService.subscribeByUrl owns the raw-URL dispatch (Task 3, design §4
// "Transactional find-or-resolve"): canonical local-account feed URLs resolve
// first and route to followLocalAccount; everything else normalizes,
// SSRF-checks, and routes to resolveAndSubscribeSource. Both targets are
// single ledger-backed transactions on the repository — this layer never
// touches the database directly.
// `isTombstoned` (V3 Task 7) resolves a URL against blocked_source_tombstones_v2
// + tombstone_aliases_v2 (the logical store's read-through query). It is optional
// so the V1 source plane keeps working with v2 off and existing callers unchanged;
// omitted (or with empty tombstone tables) it never fires, so the OFF path is
// byte-identical. A tombstoned URL resolves to the SAME generic unavailable result
// an SSRF/invalid URL returns — no oracle distinguishes the two (spec §5.1).
// `onConnected` is told after a site was connected, by whichever route; it must not throw.
export function createSourceService(repo: SourceStore, publicUrl: string | null, lookupFn?: LookupFn, isTombstoned?: (url: string) => boolean, onConnected?: () => void, tools?: FeedCheckTools): SourceService {
  const UNAVAILABLE: Refusal = { kind: 'checked', check: { kind: 'failed', reason: 'unavailable', status: null } }
  // Every way of not taking an address is one answer, with or without a check.
  const settle = (r: SubscribeResult): SubscribeResult =>
    tools && (r.kind === 'unavailable' || r.kind === 'not_subscribable') ? UNAVAILABLE : r
  // The feed here that an address was sent on to. The poller stops at the first such stop,
  // so an address saved in front of it would never bring anything.
  const ownerOf = (choice: FeedChoice) => choice.hops.map((h) => repo.sources.sourceAt(h)).find((o) => o !== null) ?? null
  const asOwner = (choice: FeedChoice): FeedChoice => ({ ...choice, url: ownerOf(choice)?.canonicalUrl ?? choice.url })
  // A refused choice keeps the address the page wrote: a changed one would show that RSC knows it.
  const refusal = (check: Exclude<FeedCheck, { kind: 'feed' }>): Refusal =>
    ({ kind: 'checked', check: check.kind === 'failed' ? check : { ...check, choices: check.choices.map((c) => (c.reason ? c : asOwner(c))).filter((c, i, all) => all.findIndex((o) => o.url === c.url) === i) } })

  return {
    async subscribeByUrl(owner: User, typed: string, commandId: string, opts: { check?: boolean } = {}): Promise<SubscribeResult> {
      if (!repo.people.isVisible(owner.id)) return { kind: 'waiting' }
      const now = new Date().toISOString()
      const url = typedAddress(typed) ?? typed // "ma.tt"
      const localHandle = localHandleForUrl(url, publicUrl)
      if (localHandle) {
        const target = await repo.getUserByHandle(repo.people.movedTo(localHandle) ?? localHandle)
        if (target && target.kind === 'local') {
          // hidden is unavailable, never fetched as a remote feed
          if (!repo.people.isVisible(target.id)) return settle({ kind: 'unavailable' })
          // The frozen contract pins the subscribe fingerprint as
          // [operation, normalizedUrl] — same as the remote branch below, so
          // two spellings of one local feed URL replay instead of conflicting.
          const command = { actorScope: 'owner' as const, actorId: owner.id, commandId, requestFingerprint: fingerprintRequest([OPERATION, normalizeSourceUrl(url)]) }
          return repo.sources.followLocalAccount({ command, ownerId: owner.id, targetId: target.id, now })
        }
      }
      // Not a local feed (or the local handle vanished): normalize + SSRF-check
      // as a remote source. Local feeds never reach checkCallbackUrl (bypass
      // per design §4/plan Global Constraints).
      const canonicalUrl = normalizeSourceUrl(url)
      // The fingerprint is of what was typed, so a repeat replays even when the feed is saved
      // under the address of another source.
      const command = { actorScope: 'owner' as const, actorId: owner.id, commandId, requestFingerprint: fingerprintRequest([OPERATION, canonicalUrl]) }
      const before = repo.sources.peekCommand<SubscribeResult>(command)
      if (before.kind === 'replay') return settle(before.result)
      if (before.kind === 'conflict') return { kind: 'conflict' }
      const guard = await checkCallbackUrl(canonicalUrl, lookupFn)
      // tombstoned resolves as generic unavailable
      if (!guard.ok || isTombstoned?.(canonicalUrl)) return settle({ kind: 'unavailable' })
      // Before anything is stored: an answer kept for a blocked feed only would show in a reused command id.
      if (tools && repo.sources.sourceAt(canonicalUrl)?.subscribable === false) return UNAVAILABLE
      let target = canonicalUrl
      if (tools && opts.check !== false) {
        const r = await tools.gate(owner.id, () => tools.check(canonicalUrl))
        if (r.kind === 'limited') return r
        if (r.kind !== 'feed') return refusal(r)
        target = asOwner(r.choice).url
      }
      const cap = Number((await repo.getSetting('max_subs_per_user')) ?? '500')
      return settle(await repo.sources.resolveAndSubscribeSource({ command, ownerId: owner.id, canonicalUrl: target, cap, now }))
    },

    async checkInstance(userId: string, url: string): Promise<Refusal | null> {
      if (!tools) return null
      const canonicalUrl = normalizeSourceUrl(url)
      if (isTombstoned?.(canonicalUrl) || repo.sources.sourceAt(canonicalUrl)) return null
      const r = await tools.gate(userId, () => tools.check(canonicalUrl))
      return r.kind === 'feed' ? null : r.kind === 'limited' ? r : refusal(r)
    },

    async findAgain(ownerId: string, sourceId: string): Promise<Refusal | { kind: 'works' | 'waiting' | 'unknown' }> {
      if (!repo.people.isVisible(ownerId)) return { kind: 'waiting' }
      const url = (await repo.sources.ownerFollowing(ownerId)).sourceSubscriptions.find((s) => s.sourceId === sourceId)?.url
      if (!url || !tools) return { kind: 'unknown' }
      const only = (choice: FeedChoice) => refusal({ kind: 'choices', choices: [{ ...choice, picked: true }], more: false })
      const isMine = (choice: FeedChoice) => choice.url === url && !choice.reason && (ownerOf(choice)?.id ?? sourceId) === sourceId
      return tools.gate(ownerId, async () => {
        const first = await tools.check(url)
        // A page followed for its own posts, or a feed of comments, comes back as a list.
        const found = first.kind === 'feed' ? [first.choice] : first.kind === 'choices' ? first.choices : []
        if (found.some(isMine)) {
          repo.sources.resetFailures(sourceId)
          return { kind: 'works' as const }
        }
        if (first.kind === 'feed') return only(first.choice)
        const front = new URL('/', url).href
        if (first.kind === 'choices' || front === url) return refusal(first)
        const home = await tools.check(front)
        return home.kind === 'feed' ? only(home.choice) : refusal(home.kind === 'choices' ? home : first)
      })
    },

    // The batch analogue of subscribeByUrl (Task 4): partitions BEFORE the
    // write — resolve canonical local feeds first (they bypass the SSRF
    // guard, same precedence as subscribeByUrl), then normalize +
    // checkCallbackUrl every remaining URL — and hands the approved
    // localTargetIds/canonicalUrls plus the pre-write unavailableCount to the
    // one importSourceSubscriptions command. No network I/O happens inside
    // that transaction.
    async importOpml(owner: User, xml: string, commandId: string): Promise<ImportSourcesResult | { kind: 'conflict' | 'waiting' }> {
      if (!repo.people.isVisible(owner.id)) return { kind: 'waiting' }
      const now = new Date().toISOString()
      const bounded = boundXml(xml)
      const parsed = parseOpml(bounded)
      const flat: ImportOutline[] = []
      flattenOutlines(parsed.body?.outlines as ImportOutline[] | undefined, flat)
      const capped = flat.slice(0, MAX_IMPORT_OUTLINES)

      const localTargetIds = new Set<string>()
      const canonicalUrls = new Set<string>()
      let unavailableCount = 0

      for (const o of capped) {
        const xmlUrl = o.xmlUrl as string
        const localHandle = localHandleForUrl(xmlUrl, publicUrl)
        if (localHandle) {
          const target = await repo.getUserByHandle(repo.people.movedTo(localHandle) ?? localHandle)
          if (target && target.kind === 'local') {
            if (!repo.people.isVisible(target.id)) { unavailableCount++; continue }
            localTargetIds.add(target.id)
            continue
          }
        }
        let canonicalUrl: string
        try {
          canonicalUrl = normalizeSourceUrl(xmlUrl)
        } catch {
          unavailableCount++ // invalid URL: generic unavailable, same as SSRF-blocked (design §4)
          continue
        }
        const guard = await checkCallbackUrl(canonicalUrl, lookupFn)
        if (!guard.ok) { unavailableCount++; continue }
        if (isTombstoned?.(canonicalUrl)) { unavailableCount++; continue } // tombstoned: same generic bucket
        canonicalUrls.add(canonicalUrl)
      }

      const cap = Number((await repo.getSetting('max_subs_per_user')) ?? '500')
      const command = { actorScope: 'owner' as const, actorId: owner.id, commandId, requestFingerprint: fingerprintRequest([IMPORT_OPERATION, bounded]) }
      const result = await repo.sources.importSourceSubscriptions({
        command,
        ownerId: owner.id,
        localTargetIds: [...localTargetIds],
        canonicalUrls: [...canonicalUrls],
        unavailableCount,
        cap,
        now,
      })
      // One number, as subscribing gives one answer: a second one would name the blocked feeds.
      return 'kind' in result ? result : { ...result, unavailable: result.unavailable + result.notSubscribable, notSubscribable: 0 }
    },

    // Plain reads (Task 5) — no command envelope, nothing to ledger.
    ownerFollowing(ownerId: string): Promise<OwnerFollowingView> {
      return repo.sources.ownerFollowing(ownerId)
    },
    publicFollowing(ownerId: string): Promise<PublicFollowingEntry[]> {
      return repo.sources.publicFollowing(ownerId)
    },

    // Stable-ID unsubscribe with last-subscription cleanup (Task 5). Fingerprint
    // is exactly ["unsubscribe", sourceId, actorId] (rev 5, review Finding 4) —
    // reusing a commandId against a different sourceId conflicts.
    async unsubscribe(ownerId: string, sourceId: string, commandId: string): Promise<UnsubscribeResult> {
      const now = new Date().toISOString()
      const command = { actorScope: 'owner' as const, actorId: ownerId, commandId, requestFingerprint: fingerprintRequest([UNSUBSCRIBE_OPERATION, sourceId, ownerId]) }
      return repo.sources.unsubscribe({ command, ownerId, sourceId, now })
    },

    // Administrator federation establishment (Task 6). Normalizes the URL the
    // same way subscribeByUrl does — an unparseable URL throws here rather than
    // reaching the repository. No SSRF guard: V1 never fetches through a source,
    // and the guard belongs with the first fetching path (Vertical 2).
    // V4 §6: the ops-token route calls this same method with actorKind
    // 'operator_token', which ledgers under scope 'ops' — the ONE difference.
    async establishFederation(input: {
      url: string; attributionMode: AttributionMode; category: AuditCategory
      note: string | null; commandId: string; actorId: string; actorKind: 'administrator' | 'operator_token'
    }): Promise<EstablishFederationResult> {
      const now = new Date().toISOString()
      const canonicalUrl = normalizeSourceUrl(input.url)
      if (isTombstoned?.(canonicalUrl)) return { kind: 'unavailable' } // tombstoned: unblock or re-establish anew
      const command = {
        actorScope: input.actorKind === 'operator_token' ? ('ops' as const) : ('administrator' as const),
        actorId: input.actorId,
        commandId: input.commandId,
        requestFingerprint: fingerprintRequest([FEDERATION_OPERATION, canonicalUrl, input.attributionMode]),
      }
      const result = await repo.sources.establishFederation({ command, canonicalUrl, attributionMode: input.attributionMode, category: input.category, note: input.note, actorKind: input.actorKind, now })
      if (result.kind === 'established') onConnected?.()
      return result
    },

    // The lifecycle transition matrix (Task 6). Fingerprint is exactly
    // [action, sourceId, actorId, attributionMode ?? ''] (rev 5, review Finding
    // 4): the [command, resource, actor] pattern plus the one payload field
    // that changes what the command means, so reusing a command id with a
    // different action or mode conflicts.
    async transition(input: {
      sourceId: string; action: SourceTransitionAction; category: AuditCategory | null
      note: string | null; attributionMode?: AttributionMode
      commandId: string; actorId: string; actorKind: 'administrator' | 'system'
    }): Promise<SourceTransitionResult> {
      const now = new Date().toISOString()
      const command = {
        actorScope: input.actorKind,
        actorId: input.actorId,
        commandId: input.commandId,
        requestFingerprint: fingerprintRequest([input.action, input.sourceId, input.actorId, input.attributionMode ?? '']),
      }
      const result = await repo.sources.transition({
        command, sourceId: input.sourceId, action: input.action, category: input.category,
        note: input.note, attributionMode: input.attributionMode, actorKind: input.actorKind, now,
      })
      if (result.kind === 'applied' && input.action === 'approve') onConnected?.()
      return result
    },
  }
}
