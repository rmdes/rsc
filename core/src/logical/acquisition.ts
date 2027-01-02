import { kindOf } from '@rsc/render/src/enclosure.ts'
import { MAX_TAGS, tagOf } from '@rsc/render/src/hashtags.ts'
import type { EventDto } from '../domain/event.ts'
import { picturesIn } from '../domain/html-pictures.ts'
import { short } from '../domain/profile.ts'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import { randomUUID, createHash } from 'node:crypto'
import { parseFeed } from 'feedsmith'
import type { DatabaseContext, WriteTx, ReadTx } from './database.ts'
import { checkFetchHop } from '../domain/push-guard.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import { atomText, parseFeedWithMeta, mergeDiscovery } from '../domain/ingest.ts'
import { readPage } from '../domain/read-page.ts'
import { choosePushTarget } from './push.ts'
import { isTombstoned } from './tombstones.ts'
import { USER_AGENT } from '../domain/user-agent.ts'
import { reasonFor, reasonForFailure } from '../domain/fetch-reason.ts'
import { linkKey, sameHost, usersSite } from '../domain/same-page.ts'
import { safely } from './mentions.ts'
import { settleShownTags } from './tags.ts'
import { normalizePermalink } from './roots.ts'
import { normalizeUtc } from './projector.ts'
import { webUrl } from '../webmentions/rules.ts'
import type {
  AcquisitionReason, AcquisitionRun, ClaimAcquisitionResult, CommitAcquisitionInput,
  ConditionalValidators, RedirectObservation, AcquisitionFinding, AdminAcquisitionCounters,
  AdminFetchProjection, EnclosureDto, FeedAbout, NewObservationVersion,
} from './types.ts'
import type { CommandEnvelope } from '../domain/types.ts'

// Bounded network acquisition (spec §1.4-1.6, §2.1-2.2). Fetches a remote source
// under strict bounds, follows redirects under the §1.6 proof rules, parses
// candidates into observation versions, and commits runs/observations/jobs/
// aliases in the §1.4 two-transaction protocol. NEVER calls a push endpoint —
// a feed advertising WebSub/rssCloud records only the inert parse-time
// push_capability_json. The runtime wires this in unconditionally (Task 10).

// The versioned bounds profile (spec §1.5). Every constant is pinned and tested.
export const BOUNDS = {
  totalDeadlineMs: 10_000,
  maxRedirects: 5,
  // Pinned equal to `api/app.ts`'s MAX_FAT_PING_BYTES (V4 Task 3 review pin):
  // the fat-ping route bounds the incoming body at the HTTP layer BEFORE this
  // module ever sees it, so a pushed document must never be admitted at a
  // larger size than this bound ever allows a fetched one. Not derived by
  // import — see MAX_FAT_PING_BYTES's comment for why — `logical-bounds.test.ts`
  // asserts the two constants stay equal instead.
  maxBodyBytes: 5 * 1024 * 1024,
  maxCandidates: 1000,
  maxEnclosures: 32,
  maxOpStringCodePoints: 2048,
  maxOpStringBytes: 8192,
  maxItemEvidenceBytes: 1024 * 1024,
  maxRawEvidenceBytes: 4096,
  boundsProfileVersion: 'v1',
  fingerprintVersion: 1 as const,
} as const

export const FEED_FETCH_HEADERS: Record<string, string> = {
  'user-agent': USER_AGENT,
  accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
}

// ---- string / evidence bounds (spec §1.5) -----------------------------------

const codePoints = (s: string): number => [...s].length
const utf8Bytes = (s: string): number => Buffer.byteLength(s, 'utf8')

// An operational identifier (delivery key) must fit BOTH the code-point and the
// UTF-8 byte bound; violating either skips the whole item (spec §1.5).
function opStringOk(s: string): boolean {
  return codePoints(s) <= BOUNDS.maxOpStringCodePoints && utf8Bytes(s) <= BOUNDS.maxOpStringBytes
}

// Digest-backed evidence (spec §1.5): an over-limit optional publisher/name claim
// becomes an inert digest instead of skipping the item. It can NEVER become an
// identifier/link/alias/convergence-key/ancestry-ref/publisher-anchor/label.
export interface DigestEvidence {
  kind: string; prefix: string; byteLength: number; codePointCount: number; sha256: string; truncated: true
}
export function digestEvidence(kind: string, value: string): DigestEvidence {
  const bytes = utf8Bytes(value)
  // Unicode-safe prefix: take whole code points up to a bounded budget.
  const prefix = [...value].slice(0, 64).join('')
  return { kind, prefix, byteLength: bytes, codePointCount: codePoints(value), sha256: createHash('sha256').update(value, 'utf8').digest('hex'), truncated: true }
}
// Bound a raw optional claim to 4,096 UTF-8 bytes, digesting past that (spec §1.5).
function boundRaw(kind: string, value: string | null): string | DigestEvidence | null {
  if (value == null) return null
  return utf8Bytes(value) > BOUNDS.maxRawEvidenceBytes ? digestEvidence(kind, value) : value
}

// contentMarkdown rides normalizedJson verbatim and is echoed straight back out as
// <source:markdown>/firehose `contentMarkdown` (feed.ts itemContentFields) — it must
// stay a plain string, never a DigestEvidence object like boundRaw's optional claims.
// It's also NOT in canonicalMaterialFor, so unlike `content` it is never bounded by
// the 1 MiB maxItemEvidenceBytes item-skip gate either — reuse that same ceiling
// here rather than inventing a new one, and drop (not truncate) past it: a truncated
// markdown blob would emit broken syntax mid-token into every reader's feed.
function boundContentMarkdown(value: string | null): string | null {
  if (value == null) return null
  return utf8Bytes(value) > BOUNDS.maxItemEvidenceBytes ? null : value
}

// ---- delivery identity (spec §2.2) ------------------------------------------

export type KeyKind = 'opaque' | 'permalink' | 'fallback'

// Deterministic source-local fallback (spec §2.2): stable across polls of the
// same content, but a changed title/content/date yields a NEW identity.
function fallbackKey(title: string | null, content: string, rawDate: string): string {
  return 'fallback:' + createHash('sha256').update((title ?? '') + '\0' + content + '\0' + rawDate).digest('hex')
}

// ---- candidate parsing (spec §1.5, §2.2) ------------------------------------

export interface Candidate {
  wireOrdinal: number
  keyKind: KeyKind
  key: string
  fingerprint: string
  canonicalMaterial: Buffer
  rawEvidenceJson: string
  normalizedJson: string
  enclosures: EnclosureDto[]
}

export interface ParseResult {
  candidates: Candidate[]
  findings: AcquisitionFinding[]
  candidateCount: number
  omitted: number
  itemsTruncated: boolean
  about: FeedAbout
}

interface RawItem {
  opaqueId: string | null
  link: string | null
  title: string | null
  content: string
  rawDate: string
  updatedAt: string | null
  inReplyTo: string | null
  // rss.chat's source:markdown — the writer's original. RSS only; no other
  // adapter has an equivalent. Rides normalizedJson, NEVER the fingerprint.
  contentMarkdown?: string | null
  sourceName: string | null
  // RSS core <source url>name</source> — the origin feed a firehose/aggregator
  // item claims (rss.chat). Only the RSS adapter carries it; others leave it
  // undefined. Its URL is what V3 origin-verification fetches (spec §7). The
  // legacy ingest path captures the same field (ingest.ts sourceFeedUrl).
  sourceFeedUrl?: string | null
  // D4: an h-cite in-reply-to's asserted author + snippet (microformats path only;
  // RSS/Atom/JSON in-reply-to are bare refs). Extracted by v1's parseInReplyTo via
  // discoverFeed; rides the observation's normalizedJson blob, not the fingerprint.
  replyContextAuthor?: string | null
  replyContextSnippet?: string | null
  enclosures: EnclosureDto[]
  event?: EventDto | null
  // Its tags apart from the text. Never in the fingerprint: one that comes later is no edit.
  categories?: unknown[]
  // Optional stable identity seed for the fallback delivery key. The feed adapters
  // leave it undefined (their rawDate is already the RAW value — empty when absent —
  // so the fallback key is stable across polls). The h-feed adapter sets it because
  // its rawDate is arrival-substituted by discoverFeed and would otherwise churn the
  // fallback key every poll (Task 4 re-review carry). See extractHfeed.
  identitySeed?: string
}

type Names = (string | undefined)[]
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

// h-feed adapter (spec §1.5): a non-feed HTML body that parses as an h-feed with
// ≥1 h-entry yields candidates in document order. Reuses ingest's discoverFeed
// (microformats-parser + mf2tojf2) rather than a second microformats path.
// Identity churn fix (Task 4 re-review carry, 2026-07-23): discoverFeed substitutes
// arrival time into `publishedAt` for a dateless entry, so using it in the fallback
// identity key churned to a NEW delivery every poll. `e.guid` is discoverFeed's
// raw-date-disciplined stable id (empty date for the dateless case, the real date
// otherwise), so it seeds a fallback key that is stable across polls exactly like a
// dateless RSS item. Presentation still falls back to arrival per §3.3.
async function extractHfeed(html: string, pageUrl: string): Promise<RawItem[]> {
  const { hentries } = await readPage(html, pageUrl)
  return hentries.map((e): RawItem => ({
    // F2: a publisher-assigned u-uid is the microformats analogue of RSS <guid> —
    // the stable identity that must survive a u-url change. Keying it opaque (over
    // the link) stops an edited uid-bearing entry forking on a slug rename, and
    // matches conversion's opaque:<uid> for the same item. Null uid ⇒ the link/
    // fallback path below, exactly as before.
    opaqueId: e.uid ?? null,
    link: e.url,
    title: e.title,
    content: e.content,
    rawDate: e.publishedAt,
    updatedAt: e.updatedAt,
    inReplyTo: e.inReplyTo,
    sourceName: e.sourceName,
    // D4: discoverFeed already ran parseInReplyTo on the h-cite; carry its author +
    // snippet through instead of dropping them (v1 ingest.ts:79-80 keeps the same pair).
    replyContextAuthor: e.replyContextAuthor,
    replyContextSnippet: e.replyContextSnippet,
    enclosures: [],
    event: e.event ?? null,
    categories: e.categories,
    identitySeed: e.guid,
  }))
}

// Without CDATA and comments. From one to the next: a search for an end that is missing would begin anew at each opening.
function withoutTexts(doc: string): string {
  let out = '', from = 0
  for (const [open] of doc.matchAll(/<!\[CDATA\[|<!--/g)) {
    const at = doc.indexOf(open, from)
    if (at === -1) continue // inside the one before
    const close = open === '<!--' ? '-->' : ']]>', end = doc.indexOf(close, at + open.length)
    if (end === -1) break
    out += doc.slice(from, at)
    from = end + close.length
  }
  return out + doc.slice(from)
}

// The feedTitle of each item's source:inReplyTo, in the order of the items: feedsmith 3.1.0 reads no attributes of it.
function answeredFeeds(doc: string, count: number): (string | null)[] {
  if (!doc.includes('feedTitle=')) return []
  const items = withoutTexts(doc).split(/<\/item\s*>/).slice(0, -1)
  if (items.length !== count) return []
  return items.map((item) => {
    const title = /<source:inReplyTo\s[^<>]*?\bfeedTitle=(?:"([^"<]*)"|'([^'<]*)')/.exec(item)
    return title ? short(decodeEntities(title[1] ?? title[2]), 200) : null
  })
}

// Wire order per adapter: RSS/Atom document order, JSON Feed array order, h-feed
// document order (spec §1.5). feedsmith yields items in document/array order, so
// ordinals follow directly. When the body is not a feedsmith-recognized feed we
// fall back to h-feed (mirroring ingest.ts's feed-first, then-h-feed, then-"no
// feed found" order); a body that is neither rethrows so acquireSource can
// terminalize the run instead of crashing the caller.
async function extractRawItems(doc: string, pageUrl: string, readPages: boolean): Promise<{ items: RawItem[]; logos?: Names; authors?: Names }> {
  const clean = doc.charCodeAt(0) === 0xfeff ? doc.slice(1) : doc
  let parsed
  try {
    parsed = parseFeed(clean)
  } catch (err) {
    if (!readPages) throw err
    const items = await extractHfeed(clean, pageUrl)
    if (items.length > 0) return { items }
    throw err
  }
  if (parsed.format === 'json') {
    const items = (parsed.feed.items ?? []).map((it): RawItem => ({
      opaqueId: str(it.id),
      link: str(it.url),
      title: str(it.title),
      content: str(it.content_html) ?? str(it.content_text) ?? '',
      rawDate: str(it.date_published) ?? '',
      updatedAt: str(it.date_modified),
      inReplyTo: null,
      sourceName: str(parsed.feed.title),
      categories: it.tags,
      enclosures: (it.attachments ?? []).filter((a) => typeof a.url === 'string').slice(0, BOUNDS.maxEnclosures).map((a) => ({ url: a.url as string, mimeType: str(a.mime_type), title: str(a.title), sizeBytes: typeof a.size_in_bytes === 'number' ? a.size_in_bytes : null, durationSeconds: typeof a.duration_in_seconds === 'number' ? a.duration_in_seconds : null })),
    }))
    return { items, logos: [parsed.feed.icon, parsed.feed.favicon], authors: (parsed.feed.items ?? []).flatMap((it) => (it.authors ?? []).map((a) => a.name)) }
  }
  if (parsed.format === 'atom') {
    const items = (parsed.feed.entries ?? []).map((it): RawItem => {
      const alt = it.links?.find((l) => l.href && (!l.rel || l.rel === 'alternate'))?.href ?? null
      const encs = (it.links ?? []).filter((l) => l.rel === 'enclosure' && l.href).slice(0, BOUNDS.maxEnclosures)
      return {
        opaqueId: str(it.id),
        link: str(alt),
        title: atomText(it.title),
        content: atomText(it.content) ?? atomText(it.summary) ?? '',
        rawDate: str(it.published) ?? str(it.updated) ?? '',
        updatedAt: str(it.updated),
        inReplyTo: it.thr?.inReplyTos?.[0]?.ref ?? it.thr?.inReplyTos?.[0]?.href ?? null,
        sourceName: atomText(parsed.feed.title),
        categories: it.categories?.map((c) => c.label ?? c.term),
        enclosures: encs.map((l) => ({ url: l.href as string, mimeType: str(l.type ?? null), title: null, sizeBytes: typeof l.length === 'number' ? l.length : null, durationSeconds: null })),
      }
    })
    return { items, logos: [parsed.feed.logo, parsed.feed.icon], authors: (parsed.feed.entries ?? []).flatMap((it) => (it.authors ?? []).map((a) => a.name)) }
  }
  if (parsed.format === 'rdf') {
    // RDF/RSS-1.0 items: no guid/enclosure namespace — link + description + dc date.
    const items = (parsed.feed.items ?? []).map((it): RawItem => ({
      opaqueId: null,
      link: str(it.link),
      title: str(it.title),
      content: str(it.description) ?? '',
      rawDate: str(it.dc?.dates?.[0] ?? null) ?? '',
      updatedAt: null,
      inReplyTo: null,
      sourceName: str(parsed.feed.title),
      enclosures: [],
    }))
    return { items, logos: [parsed.feed.image?.url], authors: (parsed.feed.items ?? []).flatMap((it) => it.dc?.creators ?? []) }
  }
  // RSS (document order).
  const named = answeredFeeds(clean, parsed.feed.items?.length ?? 0)
  const items = (parsed.feed.items ?? []).map((it, i): RawItem => ({
    opaqueId: str(it.guid?.value),
    link: str(it.link) ?? (it.guid?.value !== undefined && it.guid.isPermaLink !== false ? str(it.guid.value) : null),
    title: str(it.title),
    content: str(it.description) ?? str(it.content?.encoded) ?? '',
    rawDate: str(it.pubDate) ?? '',
    updatedAt: str(it.atom?.updated ?? null),
    inReplyTo: it.sourceNs?.inReplyTo?.value ?? it.thr?.inReplyTos?.[0]?.ref ?? null,
    replyContextAuthor: named[i] ?? null,
    contentMarkdown: boundContentMarkdown(str(it.sourceNs?.markdown ?? null)),
    // <source> attribution wins (rss.chat aggregates); the CHANNEL title is the
    // fallback name evidence, matching the atom/jsonfeed/h-feed adapters. Never
    // the item title — reconcile treats a missing name as no evidence.
    sourceName: str(it.source?.title ?? null) ?? str(parsed.feed.title),
    sourceFeedUrl: str(it.source?.url ?? null),
    categories: it.categories?.map((c) => c.name),
    enclosures: described(str(it.description), (it.enclosures ?? []).filter((e) => typeof e.url === 'string').slice(0, BOUNDS.maxEnclosures).map((e) => ({ url: e.url as string, mimeType: str(e.type ?? null), title: null, sizeBytes: typeof e.length === 'number' ? e.length : null, durationSeconds: null }))),
  }))
  // One of the two for an entry: they may spell the same person differently.
  const authors = (parsed.feed.items ?? []).flatMap((it) => it.dc?.creators ?? (it.authors ?? []).map((a) => a.name ?? a.email))
  return { items, logos: [parsed.feed.image?.url, parsed.feed.itunes?.image], authors }
}

// The first of the pictures a feed names for itself that a page may show. Never fetched here: the
// browser loads it.
function logoFrom(named: Names, feedUrl: string): string | null {
  for (const raw of named) {
    if (typeof raw !== 'string' || raw.length > 2048) continue
    const url = webUrl(URL.parse(raw, feedUrl)?.href)
    if (url?.protocol === 'https:') return url.href
  }
  return null
}

const several = (names: Names): boolean => new Set(names.map((n) => n?.trim().toLowerCase()).filter(Boolean)).size > 1

// An RSS enclosure has no words. A picture that is also in the HTML has them there.
function described(html: string | null, enclosures: EnclosureDto[]): EnclosureDto[] {
  if (!html || !enclosures.some((e) => kindOf(e.mimeType, e.url) === 'image')) return enclosures
  const alts = picturesIn(html)
  return enclosures.map((e) => ({ ...e, title: alts.get(e.url)?.slice(0, 1000) || null }))
}

// The canonical fingerprint v1 (spec §2.2): a deterministic serialization of the
// stable semantic fields, SHA-256'd. Distinct material ⇒ distinct version.
function canonicalMaterialFor(it: RawItem, keyKind: KeyKind, key: string): Buffer {
  const material = {
    v: BOUNDS.fingerprintVersion,
    keyKind, key,
    title: it.title,
    content: it.content,
    link: it.link,
    // NOT it.rawDate: dateless h-feed entries get arrival time substituted into
    // it (ingest `toIsoOrNow`), which churned a new version + "edited" marker every
    // poll (blog.om.co). A real edit still shows via `updated` (explicit, stable —
    // null when absent) and via a content change; a date-only move is noise.
    updated: it.updatedAt,
    inReplyTo: it.inReplyTo,
    // NOT e.url: podcast feeds wrap audio in tracking redirectors (podtrac/
    // byspotify/mgln.ai/…) whose URL rotates on the tracker's own cadence, which
    // would otherwise churn the fingerprint → a phantom version + "edited" marker
    // every poll (the 2026-07-25 runaway). The media's identity is its type/size/
    // duration; the volatile URL is delivery metadata, still stored for playback.
    enclosures: it.enclosures.map((e) => [e.mimeType, e.sizeBytes, e.durationSeconds]),
    // Only where there is one: any other entry must keep its fingerprint, or it would look edited.
    ...(it.event && { event: it.event }),
  }
  return Buffer.from(JSON.stringify(material), 'utf8')
}

export async function parseCandidates(doc: string, pageUrl = 'https://source.invalid/', readPages = true): Promise<ParseResult> {
  const { items, logos = [], authors = [] } = await extractRawItems(doc, pageUrl, readPages)
  const candidateCount = items.length
  const examined = Math.min(candidateCount, BOUNDS.maxCandidates)
  const omitted = candidateCount - examined
  const findings: AcquisitionFinding[] = []
  const candidates: Candidate[] = []

  // Ordinals are assigned BEFORE the cap; only ordinals 0..999 are examined, and a
  // structural skip inside that window does NOT open capacity for the omitted tail.
  for (let ordinal = 0; ordinal < examined; ordinal++) {
    const it = items[ordinal]
    // delivery key priority: exact opaque id → normalized permalink → fallback.
    let keyKind: KeyKind
    let key: string
    if (it.opaqueId) {
      keyKind = 'opaque'; key = it.opaqueId
    } else {
      const norm = it.link ? normalizePermalink(it.link) : null
      if (norm) { keyKind = 'permalink'; key = norm }
      // F1: identitySeed IS discoverFeed's stable id — `e.guid`, itself already
      // `fallbackGuid(...)` = one sha256 of the material for a link-less h-entry.
      // Prefix it directly; a SECOND hash here (the old bug) forked a duplicate
      // against conversion's `fallback:<guid>` and RSS's single-hash fallbackKey.
      else if (it.identitySeed != null) { keyKind = 'fallback'; key = 'fallback:' + it.identitySeed }
      else { keyKind = 'fallback'; key = fallbackKey(it.title, it.content, it.rawDate) }
    }
    // structural: an oversized required operational identifier skips the whole item.
    if (!opStringOk(key)) {
      findings.push({ kind: 'operational_identifier_limit', evidenceJson: JSON.stringify({ wireOrdinal: ordinal, keyKind, byteLength: utf8Bytes(key), codePointCount: codePoints(key) }) })
      continue
    }
    const canonicalMaterial = canonicalMaterialFor(it, keyKind, key)
    // structural: item evidence over 1 MiB skips the whole item.
    if (canonicalMaterial.byteLength > BOUNDS.maxItemEvidenceBytes) {
      findings.push({ kind: 'item_evidence_limit', evidenceJson: JSON.stringify({ wireOrdinal: ordinal, byteLength: canonicalMaterial.byteLength }) })
      continue
    }
    const fingerprint = createHash('sha256').update(canonicalMaterial).digest('hex')
    // Optional over-limit publisher/name claims become inert digest evidence.
    const rawEvidence = { title: boundRaw('title', it.title), sourceName: boundRaw('sourceName', it.sourceName), link: it.link, published: it.rawDate, updated: it.updatedAt, enclosureCount: it.enclosures.length }
    // originFeedUrl (spec §7): the item's claimed origin feed (RSS <source url>),
    // http(s) only — reconcile schedules verification from it on aggregate claims.
    const originFeedUrl = it.sourceFeedUrl && /^https?:\/\//i.test(it.sourceFeedUrl) ? it.sourceFeedUrl : null
    const categories = (it.categories ?? []).flatMap((c) => tagOf(c) ?? []).slice(0, MAX_TAGS)
    const normalized = { keyKind, key, permalink: it.link ? normalizePermalink(it.link) : null, inReplyTo: it.inReplyTo, contentMarkdown: it.contentMarkdown ?? null, enclosures: it.enclosures, originFeedUrl, replyContextAuthor: it.replyContextAuthor ?? null, replyContextSnippet: it.replyContextSnippet ?? null, ...(it.event && { event: it.event }), ...(categories.length && { categories }) }
    candidates.push({ wireOrdinal: ordinal, keyKind, key, fingerprint, canonicalMaterial, rawEvidenceJson: JSON.stringify(rawEvidence), normalizedJson: JSON.stringify(normalized), enclosures: it.enclosures })
  }
  return { candidates, findings, candidateCount, omitted, itemsTruncated: omitted > 0, about: { logo: logoFrom(logos, pageUrl), severalAuthors: several(authors) } }
}

// ---- bounded fetch with SSRF-per-hop + redirect proof (spec §1.5-1.6) --------

export type FetchResult =
  | { kind: 'response'; res: Response; effectiveUrl: string; redirects: RedirectObservation[]; provenAliases: string[] }
  | { kind: 'not_modified'; effectiveUrl: string; redirects: RedirectObservation[] }
  | { kind: 'ownership_collision'; redirects: RedirectObservation[]; collidedUrl: string }
  | { kind: 'loop'; redirects: RedirectObservation[] }
  | { kind: 'failure'; category: NonNullable<AdminFetchProjection['failureCategory']>; diagnostic: string; redirects: RedirectObservation[] }

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])

export interface FetchCtx {
  fetchFn: typeof fetch
  lookupFn?: LookupFn
  signal: AbortSignal
  sourceId: string
  ownedAliases: Set<string>
  validators: ConditionalValidators | null
  aliasOwner: (url: string) => string | null
  // V3 Task 7 (spec §5.1): a redirect hop landing on a tombstoned URL is rejected
  // exactly like an SSRF-blocked hop — indistinguishable network failure, no fetch.
  isTombstoned?: (url: string) => boolean
  // For a caller that wants something other than a feed (cards/photo.ts).
  headers?: Record<string, string>
  httpsOnly?: boolean
}

export async function fetchBounded(startUrl: string, ctx: FetchCtx): Promise<FetchResult> {
  const redirects: RedirectObservation[] = []
  const provenAliases: string[] = []
  const seen = new Set<string>()
  let current = startUrl
  // The permanent-proof chain begins at the canonical URL (or an already-owned
  // alias). A 302/303/307 breaks it for all LATER hops; landing on an owned alias
  // restarts a fresh permanent chain (spec §1.6).
  let chainPermanent = true

  for (let hop = 0; ; hop++) {
    if (ctx.httpsOnly && !current.startsWith('https://')) return { kind: 'failure', category: 'network', diagnostic: 'blocked not https', redirects }
    // SSRF + credential guard at fetch time AND on every hop (V1 security handoff):
    // never assume a stored row's URL was guarded at creation.
    const guard = await checkFetchHop(current, ctx.lookupFn)
    if (!guard.ok) return { kind: 'failure', category: 'network', diagnostic: `blocked ${guard.reason}`, redirects }
    // A tombstoned hop is never fetched and returns the same generic network
    // failure an SSRF-blocked hop does (spec §5.1: no oracle).
    if (ctx.isTombstoned?.(current)) return { kind: 'failure', category: 'network', diagnostic: 'blocked tombstoned', redirects }
    // alias-ownership: a hop landing on a URL owned by a DIFFERENT source is an
    // ownership collision (a domain outcome, not a scheduler failure — spec §1.6).
    const owner = ctx.aliasOwner(current)
    if (owner && owner !== ctx.sourceId) return { kind: 'ownership_collision', redirects, collidedUrl: current }

    const normalized = normalizePermalink(current) ?? current
    if (seen.has(normalized)) return { kind: 'loop', redirects }
    seen.add(normalized)

    const headers: Record<string, string> = { ...(ctx.headers ?? FEED_FETCH_HEADERS) }
    if (ctx.validators && ctx.validators.effectiveUrl === current) {
      if (ctx.validators.etag) headers['if-none-match'] = ctx.validators.etag
      if (ctx.validators.lastModified) headers['if-modified-since'] = ctx.validators.lastModified
    }

    let res: Response
    try {
      res = await ctx.fetchFn(current, { signal: ctx.signal, headers, redirect: 'manual' })
    } catch (err) {
      return { kind: 'failure', category: 'network', diagnostic: err instanceof Error ? err.message : 'fetch failed', redirects }
    }

    if (res.status === 304) return { kind: 'not_modified', effectiveUrl: current, redirects }

    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (location && REDIRECT_CODES.has(res.status)) {
      if (hop >= BOUNDS.maxRedirects) return { kind: 'failure', category: 'network', diagnostic: 'too many redirects', redirects }
      const next = new URL(location, current)
      next.hash = '' // never sent, and it would hide a blocked address
      const target = next.href
      const permanent = res.status === 301 || res.status === 308
      const proven = permanent && chainPermanent
      redirects.push({ ordinal: hop, status: res.status, fromEvidence: current, toEvidence: target, permanentProof: proven })
      if (proven && !ctx.ownedAliases.has(target)) provenAliases.push(target)
      if (!permanent) chainPermanent = false
      if (ctx.ownedAliases.has(target)) chainPermanent = true // an owned alias starts a fresh chain
      current = target
      continue
    }
    return { kind: 'response', res, effectiveUrl: current, redirects, provenAliases }
  }
}

// Read the streamed body up to the 5 MiB decoded cap (spec §1.5). The cap is enforced
// WHILE streaming — chunks are counted and the stream is cancelled the moment the total
// crosses the cap, so an oversized body is never fully buffered.
async function readUpToCap(res: Response): Promise<{ bytes: Buffer; exceeded: boolean }> {
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    return { bytes: buf.subarray(0, BOUNDS.maxBodyBytes), exceeded: buf.byteLength > BOUNDS.maxBodyBytes }
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return { bytes: Buffer.concat(chunks), exceeded: false }
    if (value) {
      chunks.push(value)
      total += value.byteLength
      if (total > BOUNDS.maxBodyBytes) {
        await reader.cancel().catch(() => {})
        return { bytes: Buffer.concat(chunks).subarray(0, BOUNDS.maxBodyBytes), exceeded: true }
      }
    }
  }
}

// The whole body or nothing: null means over the cap.
export async function readCappedBytes(res: Response): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > BOUNDS.maxBodyBytes) return null
  const { bytes, exceeded } = await readUpToCap(res)
  return exceeded ? null : bytes
}

export async function readCappedBody(res: Response): Promise<{ body: string | null; exceeded: boolean }> {
  const bytes = await readCappedBytes(res)
  return bytes ? { body: bytes.toString('utf8'), exceeded: false } : { body: null, exceeded: true }
}

// A podcast's feed holds every episode it ever had and can pass the cap; feeds list the
// newest first, so what was read holds the news. This ends a cut RSS or Atom document
// after its last whole item. Null: not such a document, or no whole item.
const CUT_FEEDS: Record<string, [lastTag: string, ending: string]> = {
  rss: ['</item>', '</channel></rss>'], 'rdf:RDF': ['</item>', '</rdf:RDF>'], feed: ['</entry>', '</feed>'],
}
function endCutFeed(cut: string): string | null {
  const root = /<([A-Za-z][\w:]*)/.exec(cut)?.[1] ?? '' // the first tag; no lookahead, so linear on any input
  const [lastTag, ending] = Object.hasOwn(CUT_FEEDS, root) ? CUT_FEEDS[root] : ['', '']
  const end = lastTag ? cut.lastIndexOf(lastTag) : -1
  return end >= 0 ? cut.slice(0, end + lastTag.length) + ending : null
}

// Oldest first would mean the news is in the part that was not read.
function oldestFirst(candidates: Candidate[]): boolean {
  const published = (c: Candidate | undefined): number => Date.parse((JSON.parse(c?.rawEvidenceJson ?? '{}') as { published?: string }).published ?? '')
  return published(candidates[0]) < published(candidates.at(-1))
}

// A feed's text, or as much as fits. Null: over the cap with nothing usable in that part.
export async function readBody(res: Response): Promise<{ body: string | null; cut: boolean }> {
  const read = await readUpToCap(res)
  const text = read.bytes.toString('utf8')
  return { body: read.exceeded ? endCutFeed(text) : text, cut: read.exceeded }
}

export function raceDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeadlineError()), ms) })
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer)) as Promise<T>
}
export class DeadlineError extends Error { constructor() { super('acquisition deadline exceeded') } }

// ---- store-side transaction functions (spec §1.4, §2.1) ---------------------
// Pure WriteTx functions; store.ts wraps each in db.write(). The engine drives
// TX1 (claim) then TX2 (commit/fail) as separate transactions.

interface SourcePolicy { id: string; canonicalUrl: string; governance: string; operation: string }

function readSourcePolicy(tx: ReadTx, sourceId: string): SourcePolicy | undefined {
  const r = tx.prepare(`SELECT id, canonical_url, governance, operation FROM remote_sources_v2 WHERE id = ?`).get(sourceId) as { id: string; canonical_url: string; governance: string; operation: string } | undefined
  return r ? { id: r.id, canonicalUrl: r.canonical_url, governance: r.governance, operation: r.operation } : undefined
}

const ZERO_COUNTERS: AdminAcquisitionCounters = { candidates: 0, seen: 0, observed: 0, unchanged: 0, skipped: 0, omitted: 0, itemsTruncated: false, bodyLimitExceeded: false, notModified: false, retentionFiltered: 0 }

export function claimAcquisition(tx: WriteTx, input: { sourceId: string; reason: AcquisitionReason; now: string }): ClaimAcquisitionResult {
  const { sourceId, reason, now } = input
  const policy = readSourcePolicy(tx, sourceId)
  if (!policy) return { kind: 'unavailable', reason: 'unknown' }
  if (policy.governance === 'blocked') return { kind: 'unavailable', reason: 'blocked' }
  if (policy.operation === 'paused') return { kind: 'unavailable', reason: 'paused' }

  // Administrator command idempotency (V1 ledger contract): a replayed command
  // returns its original run without a second fetch.
  if (reason.kind === 'administrator') {
    const prior = tx.prepare(`SELECT run_id FROM acquisition_commands_v2 WHERE actor_id = ? AND command_id = ?`).get(reason.command.actorId, reason.command.commandId) as { run_id: string | null } | undefined
    if (prior?.run_id) return { kind: 'claimed', runId: prior.run_id, canonicalUrl: policy.canonicalUrl, disposition: 'replayed' }
  }

  const runId = randomUUID()
  const runReason = reason.kind === 'administrator' ? 'administrator_refresh' : 'scheduled'
  // V4 §1.4 / FC1: a push-driven run keeps V2's `reason` vocabulary and records the
  // mechanism in the additive nullable column instead of a third reason value.
  tx.prepare(
    `INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json, failure_category, diagnostic, push_capability_json, delivery_mechanism)
     VALUES (?, ?, ?, 'processing', ?, NULL, NULL, 'pending', ?, NULL, NULL, NULL, ?)`,
  ).run(runId, sourceId, runReason, now, JSON.stringify(ZERO_COUNTERS), reason.kind === 'push' ? 'push' : null)
  if (reason.kind === 'administrator') {
    tx.prepare(
      `INSERT INTO acquisition_commands_v2 (actor_id, command_id, request_fingerprint, run_id, refusal_json, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(reason.command.actorId, reason.command.commandId, reason.command.requestFingerprint, runId, now)
  }
  return { kind: 'claimed', runId, canonicalUrl: policy.canonicalUrl, disposition: 'created' }
}

// A command arriving while the source is in flight JOINS the active run (spec
// §1.4). The association commits in its own transaction before the result.
export function associateCommand(tx: WriteTx, input: { command: CommandEnvelope; runId: string; now: string }): void {
  tx.prepare(
    `INSERT OR IGNORE INTO acquisition_commands_v2 (actor_id, command_id, request_fingerprint, run_id, refusal_json, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
  ).run(input.command.actorId, input.command.commandId, input.command.requestFingerprint, input.runId, input.now)
}

function markTerminal(tx: WriteTx, input: { runId: string; now: string; outcome: AdminFetchProjection['outcome']; counters: AdminAcquisitionCounters; failureCategory: AdminFetchProjection['failureCategory']; diagnostic: string | null; committedAt: string | null; pushCapabilityJson: string | null }): void {
  tx.prepare(
    `UPDATE acquisition_runs_v2 SET status = 'terminal', outcome = ?, counters_json = ?, failure_category = ?, diagnostic = ?, acquisition_committed_at = ?, completed_at = ?, push_capability_json = ? WHERE id = ?`,
  ).run(input.outcome, JSON.stringify(input.counters), input.failureCategory, input.diagnostic, input.committedAt, input.now, input.pushCapabilityJson, input.runId)
}

// A process's in-flight guard (inFlightMap below) starts EMPTY on every boot,
// so any acquisition_runs_v2 row still 'processing' at this exact moment (this
// runs pre-listen, before any acquisition has started) cannot belong to this
// process — it predates this boot and its owning process is gone. Certain by
// construction, not a timeout heuristic. Harmless if left alone (claimAcquisition
// never checks for an existing 'processing' row before starting a new one — only
// the in-memory map guards a double-claim) but wrong bookkeeping for any future
// admin "is this source stuck?" view. Self-contained transaction.
export function healOrphanedRuns(db: DatabaseContext, now: string): number {
  return db.write((tx) => {
    const result = tx.prepare(
      `UPDATE acquisition_runs_v2
       SET status = 'terminal', outcome = 'operational_failure', failure_category = 'interrupted',
           diagnostic = 'orphaned by process restart', completed_at = ?
       WHERE status = 'processing'`,
    ).run(now)
    return result.changes
  })
}

export function failAcquisition(tx: WriteTx, input: { runId: string; sourceId: string; now: string; outcome: 'operational_failure' | 'cancelled' | 'superseded' | 'policy_rejected'; category: AdminFetchProjection['failureCategory']; diagnostic: string | null; redirects?: RedirectObservation[]; findings?: AcquisitionFinding[] }): AcquisitionRun {
  // A mid-chain rejected hop still retains its redirect evidence (spec §1.6); a
  // parse failure still records its finding — while committing NO aliases,
  // observations, jobs, or validators.
  // The run is gone when its source was deleted during the fetch.
  const runExists = tx.prepare(`SELECT 1 FROM acquisition_runs_v2 WHERE id = ?`).get(input.runId) !== undefined
  if (runExists && input.redirects?.length) insertRedirects(tx, input.runId, input.redirects)
  if (runExists && input.findings?.length) insertFindings(tx, input.runId, input.findings, input.now)
  markTerminal(tx, { runId: input.runId, now: input.now, outcome: input.outcome, counters: ZERO_COUNTERS, failureCategory: input.category, diagnostic: input.diagnostic, committedAt: null, pushCapabilityJson: null })
  return { runId: input.runId, sourceId: input.sourceId, status: 'terminal', outcome: input.outcome }
}

export function insertRedirects(tx: WriteTx, runId: string, redirects: RedirectObservation[]): void {
  const stmt = tx.prepare(`INSERT INTO redirect_observations_v2 (id, run_id, ordinal, status, from_evidence, to_evidence, permanent_proof) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  for (const r of redirects) stmt.run(randomUUID(), runId, r.ordinal, r.status, r.fromEvidence, r.toEvidence, r.permanentProof ? 1 : 0)
}

// The address that answered a run, or undefined for a run that is no longer there.
export function answeredAt(tx: ReadTx, runId: string): string | undefined {
  return tx.prepare(
    `SELECT coalesce((SELECT to_evidence FROM redirect_observations_v2 WHERE run_id = r.id ORDER BY ordinal DESC LIMIT 1), s.canonical_url)
     FROM acquisition_runs_v2 r JOIN remote_sources_v2 s ON s.id = r.source_id WHERE r.id = ?`,
  ).pluck().get(runId) as string | undefined
}

// The redirects of the last run that got an answer. A pushed document comes without a fetch,
// from a hub that answer named, so it counts as coming from the same place.
function lastRedirects(tx: ReadTx, sourceId: string): RedirectObservation[] {
  const rows = tx.prepare(
    `SELECT ordinal, status, from_evidence AS fromEvidence, to_evidence AS toEvidence, permanent_proof AS permanentProof FROM redirect_observations_v2
     WHERE run_id = (SELECT id FROM acquisition_runs_v2 WHERE source_id = ? AND outcome IN ('parsed', 'completed_truncated', 'not_modified')
       ORDER BY started_at DESC, id DESC LIMIT 1) ORDER BY ordinal`,
  ).all(sourceId) as (Omit<RedirectObservation, 'permanentProof'> & { permanentProof: 0 | 1 })[]
  return rows.map((r) => ({ ...r, permanentProof: r.permanentProof === 1 }))
}

function insertFindings(tx: WriteTx, runId: string, findings: AcquisitionFinding[], now: string): void {
  const stmt = tx.prepare(`INSERT INTO acquisition_findings_v2 (id, run_id, kind, evidence_json, created_at) VALUES (?, ?, ?, ?, ?)`)
  for (const f of findings) stmt.run(randomUUID(), runId, f.kind, f.evidenceJson, now)
}

// One version per delivery (phase B, I4): overwrite the delivery's ONE version
// row's material + fingerprint in place on a real change — same `id`; NEVER
// `arrival_at`/`run_id` (spec I2: selection sorts on first arrival, so the
// version's OWN first-arrival tuple must stay stable — the *display* update
// time lives in `presentation_entries_v2.effective_updated_at`, not here).
// Shared verbatim by `commitAcquisition`'s changed-fingerprint branch and
// verification's `persistVerifiedDelivery` (Task 2) so the two write paths that
// can both touch a delivery's one version row can never drift apart.
export function overwriteObservationVersion(tx: WriteTx, v: { id: string; fingerprint: string; canonicalMaterial: Buffer; rawEvidenceJson: string; normalizedJson: string; now: string; runId: string }): void {
  tx.prepare(
    `UPDATE observation_versions_v2 SET fingerprint = ?, canonical_material = ?, raw_evidence_json = ?, normalized_json = ?, last_seen_at = ?, last_seen_run_id = ?, seen_count = seen_count + 1 WHERE id = ?`,
  ).run(v.fingerprint, v.canonicalMaterial, v.rawEvidenceJson, v.normalizedJson, v.now, v.runId, v.id)
}

// Re-pend the delivery's one observation job so the ordinary drain re-
// reconciles the change (never a second INSERT — `observation_version_id` is
// UNIQUE on `reconciliation_jobs_v2`, spec C1).
export function resetObservationJob(tx: WriteTx, versionId: string, now: string): void {
  tx.prepare(`UPDATE reconciliation_jobs_v2 SET status = 'pending', next_attempt_at = ? WHERE observation_version_id = ? AND kind = 'observation'`).run(now, versionId)
}

// Resolve the delivery's CURRENT-DISPLAY version — the version backing the
// top-sequence presentation entry, defined identically to the reader
// (projector.ts's projectRemote reads the same join) — NEVER an unordered
// `WHERE delivery_id = ?` scan. A cap-era (or otherwise not-yet-collapsed,
// Task 4) delivery can still have several sibling version rows; picking an
// arbitrary one via SQLite's UNIQUE(delivery_id,fingerprint) auto-index order
// silently overwrites the WRONG row — the edit lands on a version nobody
// reads, and (since that sibling has no presentation entry) applyPresentation's
// ON CONFLICT(observation_version_id) upsert becomes a plain INSERT at a NEW
// sequence, reintroducing a second presentation entry per delivery — the exact
// state phase B removes. Falls back to newest-by-arrival when the delivery has
// versions but no presentation entry yet (pre-reconcile). Shared verbatim by
// commitAcquisition's classification loop and verification's
// persistVerifiedDelivery (Task 2 review fix) so both write paths that resolve
// "the current version" can never drift apart or hand-roll a third copy.
export function findCurrentDeliveryVersion(tx: WriteTx, deliveryId: string): { id: string; fingerprint: string; canonical_material: Buffer } | undefined {
  const top = tx.prepare(
    `SELECT ov.id, ov.fingerprint, ov.canonical_material FROM observation_versions_v2 ov
     JOIN presentation_entries_v2 pe ON pe.observation_version_id = ov.id
     WHERE ov.delivery_id = ? ORDER BY pe.sequence DESC LIMIT 1`,
  ).get(deliveryId) as { id: string; fingerprint: string; canonical_material: Buffer } | undefined
  if (top) return top
  return tx.prepare(
    `SELECT id, fingerprint, canonical_material FROM observation_versions_v2 WHERE delivery_id = ? ORDER BY arrival_at DESC, id DESC LIMIT 1`,
  ).get(deliveryId) as { id: string; fingerprint: string; canonical_material: Buffer } | undefined
}

// The acquisition-result transaction (spec §1.4, §2.1). Rechecks CURRENT source
// policy; pause/block/tombstone commits NOTHING but the terminal run. Otherwise
// atomically persists redirects, findings, delivery sightings, new observation
// versions, one observation job per new version, validators, and proven aliases.
export function commitAcquisition(tx: WriteTx, input: CommitAcquisitionInput): AcquisitionRun {
  const { runId, sourceId, committedAt } = input

  // Commit-time policy recheck (spec §1.4): a stale result on a now-paused/blocked
  // source commits nothing but the rejected terminal run.
  const policy = readSourcePolicy(tx, sourceId)
  if (!policy || policy.governance === 'blocked' || policy.operation === 'paused') {
    markTerminal(tx, { runId, now: committedAt, outcome: 'policy_rejected', counters: ZERO_COUNTERS, failureCategory: 'policy', diagnostic: 'source policy changed during acquisition', committedAt, pushCapabilityJson: null })
    return { runId, sourceId, status: 'terminal', outcome: 'policy_rejected' }
  }

  insertRedirects(tx, runId, input.redirects)

  // Ownership collision (spec §1.6): run outcome + redirect evidence + conflict,
  // but NO aliases, observations, jobs, validators, or conditional-fetch changes.
  if (input.outcome === 'redirect_conflict') {
    insertFindings(tx, runId, input.findings, committedAt)
    markTerminal(tx, { runId, now: committedAt, outcome: 'redirect_conflict', counters: input.counters, failureCategory: null, diagnostic: null, committedAt, pushCapabilityJson: input.pushCapabilityJson })
    return { runId, sourceId, status: 'terminal', outcome: 'redirect_conflict' }
  }

  const counters: AdminAcquisitionCounters = { ...input.counters }

  // Body-limit / not-modified / loop terminals carry no observations.
  const parseFindings = [...input.findings]

  // Classify each candidate observation against current delivery/version state,
  // INSIDE this guarded transaction so unchanged seen-bumps are policy-guarded too.
  const findDelivery = tx.prepare(`SELECT id FROM deliveries_v2 WHERE source_id = ? AND key_kind = ? AND key = ?`)
  const bumpDelivery = tx.prepare(`UPDATE deliveries_v2 SET last_seen_at = ?, last_seen_run_id = ?, seen_count = seen_count + 1 WHERE id = ?`)
  const insertDelivery = tx.prepare(`INSERT INTO deliveries_v2 (id, source_id, key_kind, key, first_seen_at, last_seen_at, last_seen_run_id, seen_count) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`)
  const bumpVersion = tx.prepare(`UPDATE observation_versions_v2 SET last_seen_at = ?, last_seen_run_id = ?, seen_count = seen_count + 1 WHERE id = ?`)
  const insertVersion = tx.prepare(`INSERT INTO observation_versions_v2 (id, delivery_id, fingerprint_version, fingerprint, canonical_material, arrival_at, run_id, wire_ordinal, last_seen_at, last_seen_run_id, seen_count, raw_evidence_json, normalized_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
  const insertJob = tx.prepare(`INSERT INTO reconciliation_jobs_v2 (id, kind, run_id, observation_version_id, verification_batch_key, status, attempts, next_attempt_at, failure_category, diagnostic, created_at) VALUES (?, 'observation', ?, ?, NULL, 'pending', 0, ?, NULL, NULL, ?)`)
  // Heal: an item already stored WITHOUT markdown gains it on a later poll.
  // Guarded in SQL so it is idempotent by construction and needs no read-back;
  // json_extract matches both key-absent and key-null. No new version row, no
  // job re-pend, no journal effect — deliberately off the churn path.
  // Null→value only: a CHANGED markdown under unchanged markup is deliberately
  // not chased (that is the churn path).
  const healMarkdown = tx.prepare(`UPDATE observation_versions_v2 SET normalized_json = ? WHERE id = ? AND json_extract(normalized_json, '$.contentMarkdown') IS NULL`)

  const newTags = tx.prepare(`UPDATE observation_versions_v2 SET normalized_json = json_set(normalized_json, '$.categories', json(@tags)) WHERE id = @id AND ifnull(json_extract(normalized_json, '$.categories'), '[]') <> @tags`)
  const shownBy = tx.prepare(`SELECT id FROM logical_items_v2 li WHERE selected_delivery_id = @id AND id IN (SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND key = @id)`).pluck()

  // A /users/ feed that answered from another site, as RSC does for somebody who moved, has no
  // say in the posts of the first one: they stay as they were. What is new there stands alone.
  const away = usersSite(policy.canonicalUrl) !== null && input.redirects.some((hop) => !sameHost(policy.canonicalUrl, hop.toEvidence))
  const ofSite = tx.prepare(`SELECT 1 FROM logical_identity_keys_v2 d JOIN logical_identity_keys_v2 p ON p.logical_item_id = d.logical_item_id WHERE d.kind = 'delivery' AND d.key = ? AND p.kind = ?`)

  for (const obs of input.observations) {
    const norm = JSON.parse(obs.normalizedJson) as { keyKind: KeyKind; key: string; contentMarkdown?: string | null; categories?: string[] }
    counters.seen++
    // resolve-or-create the delivery (spec §2.2 identity update rides here).
    const existing = findDelivery.get(sourceId, norm.keyKind, norm.key) as { id: string } | undefined

    // Age ingest gate (retention loop-breaker): retention deletes items the feed
    // still serves, so without this an old item would be deleted then re-ingested
    // as "new" on the very next poll — a delete<->re-ingest flood. Applies ONLY to
    // a NEW delivery (never an existing one — a genuine edit must always be
    // recorded); uses the IDENTICAL content-date formula as the retention trim
    // (Task 1) so gate/trim/timeline agree on what "old" means.
    const maxAge = input.maxAgeDays ?? 0
    if (!existing && maxAge > 0) {
      const rawPub = (JSON.parse(obs.rawEvidenceJson) as { published?: string | null }).published ?? null
      const pub = normalizeUtc(rawPub)
      const contentDate = pub && pub <= committedAt ? pub : committedAt
      const cutoff = new Date(Date.parse(committedAt) - maxAge * 86400000).toISOString()
      if (contentDate < cutoff) { counters.retentionFiltered++; continue } // out-of-window: never create the delivery
    }

    if (existing && away && ofSite.get(existing.id, linkKey(policy.canonicalUrl, sourceId))) { counters.skipped++; continue }

    const deliveryId = existing?.id ?? obs.deliveryId
    if (existing) bumpDelivery.run(committedAt, runId, deliveryId)
    else insertDelivery.run(deliveryId, sourceId, norm.keyKind, norm.key, committedAt, committedAt, runId)

    const priorVersion = findCurrentDeliveryVersion(tx, deliveryId)
    if (priorVersion) {
      if (priorVersion.fingerprint === obs.fingerprint) {
        // fingerprint match: compare canonical material (spec §2.2).
        if (Buffer.compare(Buffer.from(priorVersion.canonical_material), Buffer.from(obs.canonicalMaterial)) === 0) {
          bumpVersion.run(committedAt, runId, priorVersion.id) // unchanged
          // Nor are tags: other ones are taken over, and the post is not edited. Only they: the markdown beside them is what people read.
          if (newTags.run({ id: priorVersion.id, tags: JSON.stringify(norm.categories ?? []) }).changes) {
            for (const itemId of shownBy.all({ id: deliveryId }) as string[]) safely(tx, `reading the tags of ${itemId}`, undefined, () => settleShownTags(tx, itemId, deliveryId))
          }
          // Markdown is not fingerprinted, so an item stored before capture existed
          // stays markdown-less forever without this. Rewrites the whole blob, so
          // fresh enclosure URLs / originFeedUrl ride along — harmless.
          if (norm.contentMarkdown != null) healMarkdown.run(obs.normalizedJson, priorVersion.id)
          counters.unchanged++
        } else {
          // fingerprint collision: bounded evidence, skipped, no version/job change.
          parseFindings.push({ kind: 'fingerprint_collision', evidenceJson: JSON.stringify({ deliveryId, wireOrdinal: obs.wireOrdinal, fingerprint: obs.fingerprint }) })
          counters.skipped++
        }
      } else {
        // real content change (spec §2.2): overwrite the delivery's ONE version
        // in place and re-pend its observation job so the drain reconciles it.
        overwriteObservationVersion(tx, { id: priorVersion.id, fingerprint: obs.fingerprint, canonicalMaterial: Buffer.from(obs.canonicalMaterial), rawEvidenceJson: obs.rawEvidenceJson, normalizedJson: obs.normalizedJson, now: committedAt, runId })
        resetObservationJob(tx, priorVersion.id, committedAt)
        counters.observed++
      }
      continue
    }
    // new delivery: first observation version + one observation job (the one
    // legitimate insert — every subsequent change overwrites this same row).
    insertVersion.run(obs.id, deliveryId, BOUNDS.fingerprintVersion, obs.fingerprint, Buffer.from(obs.canonicalMaterial), committedAt, runId, obs.wireOrdinal, committedAt, runId, obs.rawEvidenceJson, obs.normalizedJson)
    insertJob.run(randomUUID(), runId, obs.id, committedAt, committedAt)
    counters.observed++
  }

  insertFindings(tx, runId, parseFindings, committedAt)

  // Validators: source acquisition state indexed by the final effective URL.
  if (input.validators) {
    tx.prepare(
      `INSERT INTO source_validators_v2 (source_id, effective_url, etag, last_modified) VALUES (?, ?, ?, ?)
       ON CONFLICT(source_id, effective_url) DO UPDATE SET etag = excluded.etag, last_modified = excluded.last_modified`,
    ).run(sourceId, input.validators.effectiveUrl, input.validators.etag, input.validators.lastModified)
  }

  if (input.about) {
    const { logo, severalAuthors } = input.about
    // Several authors once: for good. Their older posts are still here after they left the feed.
    tx.prepare(`INSERT INTO source_about (source_id, logo, several_authors) VALUES (?, ?, ?) ON CONFLICT (source_id) DO UPDATE SET logo = excluded.logo, several_authors = MAX(several_authors, excluded.several_authors)`)
      .run(sourceId, logo, severalAuthors ? 1 : 0)
    tx.prepare(`DELETE FROM source_about WHERE source_id = ? AND logo IS NULL AND several_authors = 0`).run(sourceId)
  }

  // Proven permanent-chain targets become source aliases (spec §1.6); redirecting
  // to an already-owned alias is a no-op via INSERT OR IGNORE.
  const aliasStmt = tx.prepare(`INSERT OR IGNORE INTO source_aliases_v2 (url, source_id, created_at) VALUES (?, ?, ?)`)
  for (const url of input.aliases) aliasStmt.run(url, sourceId, committedAt)

  // A feed over the size cap may still have been read in part: that is a success.
  const failureCategory = input.outcome !== 'operational_failure' ? null : input.failureCategory ?? (counters.bodyLimitExceeded ? 'too_large' : 'no_answer')
  markTerminal(tx, { runId, now: committedAt, outcome: input.outcome, counters, failureCategory, diagnostic: null, committedAt, pushCapabilityJson: input.pushCapabilityJson })
  return { runId, sourceId, status: 'terminal', outcome: input.outcome }
}

// ---- the acquisition engine (spec §1.4) -------------------------------------

export interface AcquisitionDeps {
  db: DatabaseContext
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  deadlineMs?: number
  now?: () => string
  // Read LIVE (not baked in at construction) so an admin's cap change takes
  // effect on the very next poll — same posture as runtime.ts's trim cap.
  getSetting?: (key: string) => Promise<string | undefined>
}

export interface AcquisitionEngine {
  acquireSource(sourceId: string, reason: AcquisitionReason, signal?: AbortSignal): Promise<AcquisitionRun | { kind: 'unavailable'; reason: string }>
  inFlight(sourceId: string): boolean
}

// Read the per-source acquisition context the engine needs before fetching:
// conditional validators, the source's own aliases, and a URL→owner resolver.
function readContext(tx: ReadTx, sourceId: string, canonicalUrl: string): { validators: ConditionalValidators | null; effectiveBaseUrl: string; ownedAliases: Set<string>; aliasOwner: (url: string) => string | null; isTombstoned: (url: string) => boolean } {
  const vRows = tx.prepare(`SELECT effective_url, etag, last_modified FROM source_validators_v2 WHERE source_id = ?`).all(sourceId) as { effective_url: string; etag: string | null; last_modified: string | null }[]
  // Prefer the canonical URL's validators; else any other recorded URL's. This
  // table is a conditional-GET cache keyed by (source_id, effective_url) — it
  // carries NO timestamp, so the fallback is arbitrary, not "most recent", and
  // it must never be read as a statement about where the source lives today.
  const pick = vRows.find((v) => v.effective_url === canonicalUrl) ?? vRows[0]
  const validators = pick ? { effectiveUrl: pick.effective_url, etag: pick.etag, lastModified: pick.last_modified } : null
  const aRows = tx.prepare(`SELECT url FROM source_aliases_v2 WHERE source_id = ?`).all(sourceId) as { url: string }[]
  const ownedAliases = new Set(aRows.map((a) => a.url))
  // Where the source lives today. source_aliases_v2 stores redirect TARGETS,
  // written only for a PROVEN permanent hop (see fetchBounded's provenAliases at
  // §1.6), so its newest row IS the current post-redirect location — and unlike
  // the validator cache it is header-independent. Ordering is explicit and
  // recency-correct: created_at DESC, then rowid DESC to break the tie between
  // several hops of one chain, which all commit at the same instant (rowid is
  // insertion order, so the chain's last target wins). Never index order.
  const newest = tx.prepare(`SELECT url FROM source_aliases_v2 WHERE source_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(sourceId) as { url: string } | undefined
  const effectiveBaseUrl = newest?.url ?? canonicalUrl
  const aliasOwner = (url: string): string | null => {
    const c = tx.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).get(url) as { id: string } | undefined
    if (c) return c.id
    const a = tx.prepare(`SELECT source_id FROM source_aliases_v2 WHERE url = ?`).get(url) as { source_id: string } | undefined
    // Only within its site, as sourceAt (source-sqlite.ts): a stranger's address can forward to a feed.
    return a && sameHost(url, (tx.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(a.source_id) as string)) ? a.source_id : null
  }
  return { validators, effectiveBaseUrl, ownedAliases, aliasOwner, isTombstoned: (url) => isTombstoned(tx, url) }
}

export function createAcquisition(deps: AcquisitionDeps): AcquisitionEngine {
  const { db } = deps
  const fetchFn = deps.fetchFn ?? fetch
  const now = deps.now ?? (() => new Date().toISOString())
  const getSetting = deps.getSetting ?? (async () => undefined)
  const deadlineMs = deps.deadlineMs ?? BOUNDS.totalDeadlineMs
  // Per-source in-process in-flight flag (spec §1.4): covers fetch+parse+result
  // transaction, not later reconciliation. A crash clears it with the process
  // (the Map is process memory); startup begins with none active.
  // ponytail: in-process Map; distributed claims only if core ever multi-process.
  const inFlightMap = new Map<string, string>()

  // The post-body half of an acquisition, shared by a FETCHED poll and a
  // PUSH-DELIVERED document (V4 §1.4): parse under the §1.5 bounds profile, map
  // candidates to observation versions, record the inert push-capability evidence,
  // and commit through the same result transaction (jobs + commit-time policy
  // recheck included). `res` is null for a delivered body — it has no headers, so
  // no Link-header discovery and no conditional validators.
  // Over the size cap with nothing usable in the part that was read.
  function overCap({ runId, sourceId, redirects, committedAt }: { runId: string; sourceId: string; redirects: RedirectObservation[]; committedAt: string }): AcquisitionRun {
    return db.write((tx) => commitAcquisition(tx, { runId, sourceId, committedAt, validators: null, redirects, aliases: [], observations: [], findings: [], counters: { ...ZERO_COUNTERS, bodyLimitExceeded: true }, outcome: 'operational_failure', pushCapabilityJson: null }))
  }

  async function commitFromBody(input: { runId: string; sourceId: string; body: string; cut?: boolean; effectiveUrl: string; res: Response | null; redirects: RedirectObservation[]; aliases: string[]; committedAt: string }): Promise<AcquisitionRun> {
    const { runId, sourceId, body, cut = false, effectiveUrl, res, redirects, aliases, committedAt } = input
    // An unparseable body (not a feed, not an h-feed) must terminalize the run —
    // never reject and leave it stuck in 'processing'. Redirect evidence is
    // retained; nothing else is committed.
    const ok = !res || res.status < 400
    let parsed: ParseResult
    try {
      parsed = await parseCandidates(body, effectiveUrl, ok)
    } catch (err) {
      if (cut) return overCap(input)
      const reason = (res && reasonFor(res, body)) ?? 'not_a_feed'
      const message = ok ? (err instanceof Error ? err.message : 'unparseable body') : `HTTP ${res!.status}`
      return db.write((tx) => failAcquisition(tx, { runId, sourceId, now: committedAt, outcome: 'operational_failure', category: reason, diagnostic: message, redirects, findings: [{ kind: 'parser_item_error', evidenceJson: JSON.stringify({ message }) }] }))
    }
    if (cut && (parsed.candidates.length === 0 || oldestFirst(parsed.candidates))) return overCap(input)
    const observations: NewObservationVersion[] = parsed.candidates.map((c) => ({ id: randomUUID(), deliveryId: randomUUID(), wireOrdinal: c.wireOrdinal, arrivalAt: committedAt, fingerprintVersion: BOUNDS.fingerprintVersion, fingerprint: c.fingerprint, canonicalMaterial: c.canonicalMaterial, rawEvidenceJson: c.rawEvidenceJson, normalizedJson: c.normalizedJson }))

    // Inert push-capability evidence (spec §1.2): parse-time discovery only —
    // NEVER contact the hub/cloud. Reuses ingest's discovery + push-in's target.
    const pushCapabilityJson = await pushCapabilityFrom(body, res ?? new Response(null), effectiveUrl)

    const etag = res?.headers.get('etag') ?? null
    const lastModified = res?.headers.get('last-modified') ?? null
    const validators: ConditionalValidators | null = etag || lastModified ? { effectiveUrl, etag, lastModified } : null

    const counters: AdminAcquisitionCounters = { ...ZERO_COUNTERS, candidates: parsed.candidateCount, omitted: parsed.omitted, itemsTruncated: cut || parsed.itemsTruncated, bodyLimitExceeded: cut }
    const outcome: AdminFetchProjection['outcome'] = counters.itemsTruncated ? 'completed_truncated' : 'parsed'

    // Live cap (Task 2): read here, not baked in at construction, so an admin's
    // change takes effect on the very next poll — same posture as runtime.ts's
    // trim cap. Only this, the ONE real commit site, ever sets maxAgeDays.
    const maxAgeDays = Number((await getSetting('max_remote_item_age_days')) ?? '0')

    // A pushed document may hold only the new entries, and a cut one has lost its end.
    const about = res && !(cut && !parsed.about.logo && !parsed.about.severalAuthors) ? parsed.about : undefined
    return db.write((tx) => commitAcquisition(tx, { runId, sourceId, committedAt, validators, redirects, aliases, observations, findings: parsed.findings, counters, outcome, pushCapabilityJson, about, maxAgeDays }))
  }

  async function acquireSource(sourceId: string, reason: AcquisitionReason, signal?: AbortSignal): Promise<AcquisitionRun | { kind: 'unavailable'; reason: string }> {
    // Join an active run instead of a second fetch (spec §1.4).
    const active = inFlightMap.get(sourceId)
    if (active) {
      if (reason.kind === 'administrator') {
        const command = reason.command
        db.write((tx) => associateCommand(tx, { command, runId: active, now: now() }))
        return { runId: active, sourceId, status: 'processing', outcome: 'pending' }
      }
      return { kind: 'unavailable', reason: 'unscheduled' }
    }

    // TX1: command-to-run association (and run creation) commits BEFORE the result.
    const claim = db.write((tx) => claimAcquisition(tx, { sourceId, reason, now: now() }))
    if (claim.kind === 'unavailable') return claim
    if (claim.disposition === 'replayed') {
      const row = db.read((tx) => tx.prepare(`SELECT status, outcome FROM acquisition_runs_v2 WHERE id = ?`).get(claim.runId)) as { status: 'processing' | 'terminal'; outcome: AdminFetchProjection['outcome'] } | undefined
      return { runId: claim.runId, sourceId, status: row?.status ?? 'terminal', outcome: row?.outcome ?? 'pending' }
    }

    const runId = claim.runId
    inFlightMap.set(sourceId, runId)
    try {
      const ctxData = db.read((tx) => readContext(tx, sourceId, claim.canonicalUrl))

      // A fat ping delivered the document (V4 §1.4): the fetch is SKIPPED and the
      // delivered body IS the document. Everything after it — bounds profile,
      // observation writer, reconciliation jobs, commit-time policy recheck — is
      // the poll's own path, unchanged.
      if (reason.kind === 'push' && reason.document !== null) {
        // Relative-link base (V4 Task 3 review pin): remote_sources_v2.canonical_url
        // is NEVER updated on a permanent redirect (only source_aliases_v2 gains a
        // row — grep confirms no UPDATE ... SET canonical_url anywhere). A push
        // carries no fetch, so unlike the poll path it cannot re-walk the redirect
        // chain to learn today's effective URL; it uses readContext's
        // effectiveBaseUrl — the newest proven permanent-redirect target, i.e. the
        // direct record that the source moved — falling back to canonicalUrl when
        // it never has. Getting this wrong yields a second identity key for an item
        // the poll cadence keeps re-seeing under the first.
        return await commitFromBody({ runId, sourceId, body: reason.document, effectiveUrl: ctxData.effectiveBaseUrl, res: null, redirects: db.read((tx) => lastRedirects(tx, sourceId)), aliases: [], committedAt: now() })
      }
      const fetchSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]) : AbortSignal.timeout(deadlineMs)
      const ctx: FetchCtx = { fetchFn, lookupFn: deps.lookupFn, signal: fetchSignal, sourceId, ownedAliases: ctxData.ownedAliases, validators: ctxData.validators, aliasOwner: ctxData.aliasOwner, isTombstoned: ctxData.isTombstoned }

      const failFetch = (err: unknown, redirects?: RedirectObservation[]): AcquisitionRun => {
        const timeout = err instanceof DeadlineError || (err instanceof Error && err.name === 'TimeoutError')
        return db.write((tx) => failAcquisition(tx, { runId, sourceId, now: now(), outcome: 'operational_failure', category: timeout ? 'timeout' : 'no_answer', diagnostic: err instanceof Error ? err.message : 'fetch failed', redirects }))
      }

      let result: FetchResult
      try {
        result = await raceDeadline(fetchBounded(claim.canonicalUrl, ctx), deadlineMs)
      } catch (err) {
        return failFetch(err)
      }

      const committedAt = now()

      if (result.kind === 'failure') {
        return db.write((tx) => failAcquisition(tx, { runId, sourceId, now: committedAt, outcome: 'operational_failure', category: reasonForFailure(result.diagnostic), diagnostic: result.diagnostic, redirects: result.redirects }))
      }
      if (result.kind === 'loop') {
        return db.write((tx) => commitAcquisition(tx, { runId, sourceId, committedAt, validators: null, redirects: result.redirects, aliases: [], observations: [], findings: [{ kind: 'redirect_loop', evidenceJson: JSON.stringify({ hops: result.redirects.length }) }], counters: { ...ZERO_COUNTERS }, outcome: 'operational_failure', failureCategory: 'redirects', pushCapabilityJson: null }))
      }
      if (result.kind === 'ownership_collision') {
        return db.write((tx) => commitAcquisition(tx, { runId, sourceId, committedAt, validators: null, redirects: result.redirects, aliases: [], observations: [], findings: [{ kind: 'redirect_ownership_conflict', evidenceJson: JSON.stringify({ collidedUrl: result.collidedUrl }) }], counters: { ...ZERO_COUNTERS }, outcome: 'redirect_conflict', pushCapabilityJson: null }))
      }
      if (result.kind === 'not_modified') {
        // A 304 keeps its validators (spec §1.6) and records notModified.
        return db.write((tx) => commitAcquisition(tx, { runId, sourceId, committedAt, validators: ctxData.validators, redirects: result.redirects, aliases: [], observations: [], findings: [], counters: { ...ZERO_COUNTERS, notModified: true }, outcome: 'not_modified', pushCapabilityJson: null }))
      }

      // A parsed response: read the body under the streaming cap. fetchSignal is
      // still live here, so a stalled or dropped body rejects and must terminalize.
      let read: Awaited<ReturnType<typeof readBody>>
      try {
        read = await readBody(result.res)
      } catch (err) {
        return failFetch(err, result.redirects)
      }
      const { body } = read
      if (body === null) return overCap({ runId, sourceId, redirects: result.redirects, committedAt })

      return await commitFromBody({ runId, sourceId, body, cut: read.cut, effectiveUrl: result.effectiveUrl, res: result.res, redirects: result.redirects, aliases: result.provenAliases, committedAt })
    } finally {
      inFlightMap.delete(sourceId)
    }
  }

  return { acquireSource, inFlight: (sourceId) => inFlightMap.has(sourceId) }
}

// Parse-time push-capability discovery, folded to the inert {mode,endpoint,topic}
// evidence shape (spec §1.2). Best-effort: a parse failure yields no evidence and
// never fails the run. NO push endpoint is ever contacted — this only records
// what the feed advertises. Reuses ingest's discovery merge + push-in's target
// chooser rather than reimplementing the WebSub/rssCloud advertisement parsing.
// ponytail: a second (discovery-only) parse of the already-fetched body; fine at
// ≤5 MiB once per poll — collapse into one parse if poll read-volume ever bites.
async function pushCapabilityFrom(body: string, res: Response, effectiveUrl: string): Promise<string | null> {
  try {
    const { discovery } = await parseFeedWithMeta(body)
    const merged = mergeDiscovery(res, discovery)
    const target = choosePushTarget(merged, effectiveUrl)
    return target ? JSON.stringify(target) : null
  } catch {
    return null
  }
}
