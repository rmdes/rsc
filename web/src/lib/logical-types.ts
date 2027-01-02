// Browser-safe mirror of Core's logical-v2 wire contracts (spec §3.4-3.6, §5).
// PURE — no `$env`, no fetch — so both the server client (logical-api.ts) and the
// client reducer (logical-live.ts) can import it. Every v2 JSON envelope and
// stream event carries `model: 'logical-v2'`; Web VALIDATES each one here and
// FAILS CLOSED on a mismatch (spec §5.6 carve 2) rather than casting to v1.

import type { EventInfo, Goer } from './events'
import { linkText } from './link.ts'
import { isNetwork, type FromThere, type ThereAnswer } from './networks.ts'
import { LINE_KINDS, ROW_KINDS, type Acts, type Row, type Act, type LinkCardInfo, type PageCardInfo, type Person, type PostKind, type ThreadReply, type ThreadResponses, type Start, type TimelineEntry } from './types.ts'

// --- Wire DTOs (verbatim from core/src/logical/types.ts) ---------------------

export type SelectedAuthor =
	| { kind: 'local'; id: string; handle: string; displayName: string; avatar?: string | null }
	| {
			kind: 'remote_publisher'
			id: string
			displayName: string
			canonicalFeedUrl: string | null
			profileAvailable: boolean
			attributionLevel: 'bound_single_publisher' | 'aggregate_assertion' | 'source_scoped_fallback'
			person?: Person | null
			logo?: string | null
	  }

export type ReplyContextDto = { kind: 'asserted_external'; authorLabel: string | null; snippet: string | null; url: string | null }

export type EnclosureDto = { url: string; mimeType: string | null; title: string | null; sizeBytes: number | null; durationSeconds: number | null }

export type LogicalItemDto = {
	kind: 'logical_item'
	id: string
	origin: 'local' | 'remote'
	parentResolutionState: 'none' | 'missing' | 'ambiguous' | 'resolved'
	parentLogicalItemId: string | null
	threadRootId: string | null
	selectedAuthor: SelectedAuthor
	title: string | null
	content: string | null
	contentMarkdown: string | null
	permalink: string | null
	inReplyToRef?: string | null
	replyAddress?: string | null
	pageCard?: PageCardInfo | null
	linkCard?: LinkCardInfo | null
	event?: EventInfo | null
	tags?: { name: string; inText: boolean }[]
	byTag?: string
	unread?: true
	postKind?: PostKind
	titleIsText?: boolean
	act?: Act | null
	copies?: TimelineEntry['copies']
	answersThere?: TimelineEntry['answersThere']
	sourceLink: string | null
	replyContext: ReplyContextDto | null
	answers?: TimelineEntry['answers']
	enclosures: EnclosureDto[]
	publishedAt: string
	updatedAt: string | null
	updatedAtProvenance: 'explicit' | 'arrival' | 'legacy_unknown' | null
	directReplyCount: number
	conversationReplyCount: number
	classification: { personal: boolean; federated: boolean }
	sameAs?: string
}

export type PublicLocalAccount = { id: string; handle: string; displayName: string }
export type PublicPublisher = { id: string; displayName: string; canonicalFeedUrl: string; identityLevel: 'feed_anchored' }

export type TimelineLens =
	| { kind: 'public' }
	| { kind: 'local' }
	| { kind: 'personal'; account: PublicLocalAccount }
	| { kind: 'local_author'; account: PublicLocalAccount }
	| { kind: 'publisher'; publisher: PublicPublisher }
	| { kind: 'federated' }
	| { kind: 'channel'; account: PublicLocalAccount; channel: string }
	| { kind: 'tag'; tag: string; author?: { id: string; handle: string; displayName: string }; publisher?: { id: string; displayName: string } }

export type LogicalTimelineEnvelope = { model: 'logical-v2'; lens: TimelineLens; timeline: LogicalItemDto[]; nextCursor: string | null; journalCursor: string; asOf?: string }

export type ThreadNode =
	| { kind: 'item'; item: LogicalItemDto }
	| { kind: 'placeholder'; logicalItemId: string; parentLogicalItemId: string | null; timelineSortAt: string; placeholderKind: 'unavailable' }
export type LogicalThreadEnvelope = {
	model: 'logical-v2'
	requestedLogicalItemId: string
	rootId: string | null
	nodes: ThreadNode[]
	truncated: { depth: boolean; nodes: boolean; cycle: boolean }
	journalCursor: string
	// An older core sends none of these: read with threadResponses.
	responses?: unknown
	webmentionEndpoint?: unknown
	rows?: unknown
	fromNetworks?: unknown
	goes?: unknown
}

export type LogicalHistoryEntry = {
	sequence: number
	title: string | null
	content: string | null
	markdown: string | null
	permalink: string | null
	enclosures: EnclosureDto[]
	updatedAt: string | null
	updatedAtProvenance: 'explicit' | 'arrival' | 'legacy_unknown' | null
	current: boolean
}
export type LogicalHistoryEnvelope = { model: 'logical-v2'; logicalItemId: string; origin: 'local' | 'remote'; entries: LogicalHistoryEntry[]; currentSequence: number; journalCursor: string }

// GET /me/for-you: the one envelope without `model`. `yours` is the member's post that was
// answered, with the start of its text ('' when it has none). `response`: from another website.
// `there`: an answer to a copy of it. `act`: what a post with words of its own does with one of the member's; of `act`, and of a `mention` that does it too. `acts`: a line, with nothing but `yours`.
export type ForYouEntryDto = { why: 'reply' | 'mention' | 'event' | 'act' | 'acts'; arrivedAt: string; yours: { id: string; text: string; start: Start | null } | null } & { there?: ThereAnswer | null; act?: { does: WordedAct }; acts?: Acts } & ({ item: LogicalItemDto; response: null } | { item: null; response: ThreadReply | null })
export const WORDED_ACTS = ['quote', 'rsvp', 'like', 'repost', 'bookmark'] as const
export type WordedAct = (typeof WORDED_ACTS)[number]
export type ForYouEnvelope = { entries: ForYouEntryDto[]; nextCursor: string | null; asOf: string | null; seenAt: string | null }

export type ReplyCountOverlay = { rootLogicalItemId: string; rootConversationReplyCount: number }
export type LogicalV2StreamEvent =
	| { model: 'logical-v2'; kind: 'upsert'; logicalItemId: string; item: LogicalItemDto; replyCounts?: ReplyCountOverlay }
	| { model: 'logical-v2'; kind: 'remove'; logicalItemId: string; replyCounts?: ReplyCountOverlay }
	| { model: 'logical-v2'; kind: 'reset' }

// --- V3 admin review DTOs (verbatim from core/src/logical/types.ts) ----------
// The bounded evidence-review surface behind GET /admin/items/:id and the
// source→items / tombstone reads. Admin-only, same-origin envelopes: the client
// (logical-api.ts) CASTS these — NOT fail-closed-validated like the ordinary read
// envelopes above — because raw evidence is rendered as ESCAPED TEXT (Svelte
// default `{expr}`), never {@html}, never routed through the sanitizer. These
// live here (pure, browser-safe) so the item-review component can `import type`
// them without pulling $env into the browser bundle.

export type AttributionLevel = 'verified_origin' | 'bound_single_publisher' | 'aggregate_assertion' | 'source_scoped_fallback'

// V3's AuditCategory (core/src/domain/types.ts) — the eight moderation values that
// back the required category <select> on the hide/restore/purge/unblock forms.
export type AuditCategory = 'spam' | 'abuse' | 'illegal_content' | 'compromised_source' | 'operator_policy' | 'false_positive' | 'remediated' | 'other'
export const AUDIT_CATEGORIES: AuditCategory[] = ['spam', 'abuse', 'illegal_content', 'compromised_source', 'operator_policy', 'false_positive', 'remediated', 'other']

export type AdminDeliveryRow = { deliveryId: string; sourceId: string; eligible: boolean; keyKind: string; key: string; firstSeenAt: string }
export type AdminClaimRow = { claimId: string; evidenceLevel: AttributionLevel; publisherId: string; firstSeenAt: string; observationVersionId: string; conflictIds: string[] }
export type AdminConflictRow = { conflictId: string; kind: string; disputed: string; logicalItemId: string | null; observationVersionId: string | null; createdAt: string }
export type AdminItemVerification = { publisherFeedUrl: string; state: 'pending' | 'verified' | 'unverified'; attempts: number; lastCheckedAt: string | null }
export type AdminItemDetail = {
	model: 'logical-v2'
	logicalItemId: string
	origin: 'local' | 'remote'
	state: 'ordinary' | 'hidden' | 'unsupported' | 'structural_tombstone' | 'deleted_local'
	hiddenAt: string | null
	selected: { deliveryId: string | null; publisherId: string | null; attributionLevel: AttributionLevel | null }
	parentLogicalItemId: string | null
	threadRootId: string | null
	counts: { deliveries: number; claims: number; conflicts: number; audit: number }
	deliveries: AdminDeliveryRow[]
	claims: AdminClaimRow[]
	conflicts: AdminConflictRow[]
	verification: AdminItemVerification[]
}
export type AdminSourceItemRow = { logicalItemId: string; state: AdminItemDetail['state']; timelineSortAt: string; hiddenAt: string | null; title: string | null; excerpt: string }
export type ItemAuditEvent = { id: string; logicalItemId: string; commandId: string; actorId: string | null; actorKind: 'administrator' | 'system'; action: string; category: AuditCategory | null; note: string | null; resultJson: string; createdAt: string }
export type TombstoneView = { id: string; canonicalUrl: string; action: 'block' | 'purge'; category: AuditCategory; note: string | null; createdAt: string; aliases: string[] }

// --- Fail-closed validation --------------------------------------------------

// A v2 payload arrived that Core said would be logical-v2 but does not match the
// frozen shape. Distinct from a network/degrade error: callers translate this
// into a fail-closed page/stream close, NEVER a v1 fallback (spec §5.6 carve 2).
export class LogicalContractError extends Error {
	constructor(what: string) {
		super(`logical-v2 contract violation: ${what}`)
		this.name = 'LogicalContractError'
	}
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null
const isV2 = (x: unknown): x is Record<string, unknown> => isObj(x) && x.model === 'logical-v2'

function isLogicalItem(x: unknown): x is LogicalItemDto {
	if (!isObj(x)) return false
	return (
		x.kind === 'logical_item' &&
		typeof x.id === 'string' &&
		(x.origin === 'local' || x.origin === 'remote') &&
		isObj(x.selectedAuthor) &&
		typeof x.publishedAt === 'string' &&
		typeof x.conversationReplyCount === 'number' &&
		isObj(x.classification)
	)
}

export function asLogicalTimeline(x: unknown): LogicalTimelineEnvelope {
	if (!isV2(x)) throw new LogicalContractError('timeline model')
	if (!Array.isArray(x.timeline) || typeof x.journalCursor !== 'string' || !isObj(x.lens)) throw new LogicalContractError('timeline shape')
	if (!x.timeline.every(isLogicalItem)) throw new LogicalContractError('timeline item')
	return x as unknown as LogicalTimelineEnvelope
}

export function asLogicalThread(x: unknown): LogicalThreadEnvelope {
	if (!isV2(x)) throw new LogicalContractError('thread model')
	if (!Array.isArray(x.nodes)) throw new LogicalContractError('thread shape')
	for (const n of x.nodes) {
		if (!isObj(n)) throw new LogicalContractError('thread node')
		if (n.kind === 'item' && !isLogicalItem(n.item)) throw new LogicalContractError('thread item node')
		if (n.kind !== 'item' && n.kind !== 'placeholder') throw new LogicalContractError('thread node kind')
	}
	return x as unknown as LogicalThreadEnvelope
}

// Beside the thread, so never a reason not to show it: what is missing or malformed is left out.
const strings = (x: unknown, ...keys: string[]): boolean => isObj(x) && keys.every((k) => typeof x[k] === 'string')
const listOf = <T>(x: unknown, ok: (v: T) => boolean): T[] => (Array.isArray(x) ? x.filter(ok) : [])

const isResponse = (r: unknown): boolean => strings(r, 'id', 'postId', 'page', 'site', 'authorName', 'content', 'publishedAt') && !Number.isNaN(Date.parse((r as ThreadReply).publishedAt)) && Array.isArray((r as ThreadReply).answers)

export function threadResponses(x: unknown): ThreadResponses {
	return { replies: listOf<ThreadReply>(isObj(x) ? x.replies : null, isResponse) }
}
const isPeople = (x: unknown): boolean => Array.isArray(x) && x.every((p) => strings(p, 'name'))
export const rowsOf = (x: unknown): Row[] => listOf<Row>(x, (r) => isObj(r) && ROW_KINDS.includes(r.kind) && typeof r.count === 'number' && isPeople(r.people))

// Null: the post is no event.
export const goersOf = (x: unknown): Goer[] | null => (Array.isArray(x) ? listOf<Goer>(x, (g) => strings(g, 'answer', 'name', 'url')) : null)


const isThere = (a: unknown): boolean => strings(a, 'key', 'postId', 'name', 'handle', 'profile', 'text', 'url', 'publishedAt') && isNetwork((a as ThereAnswer).network) && !Number.isNaN(Date.parse((a as ThereAnswer).publishedAt))

export function fromThere(x: unknown): FromThere | null {
	if (!isObj(x)) return null
	const answers = listOf<ThereAnswer>(x.answers, isThere)
	return answers.length ? { answers } : null
}

export function asLogicalHistory(x: unknown): LogicalHistoryEnvelope {
	if (!isV2(x)) throw new LogicalContractError('history model')
	if (!Array.isArray(x.entries) || typeof x.logicalItemId !== 'string') throw new LogicalContractError('history shape')
	return x as unknown as LogicalHistoryEnvelope
}

const oneOf = (list: readonly string[], x: unknown): boolean => isObj(x) && list.includes(x.does as string)
const isActs = (x: unknown): boolean => {
	if (!oneOf(LINE_KINDS, x)) return false
	const { does, newest, count, people, said } = x as unknown as Acts
	return typeof newest === 'string' && typeof count === 'number' && isPeople(people) && (does !== 'rsvp' || (isObj(said) && [said.yes, said.maybe, said.no].every((n) => typeof n === 'number')))
}

export function asForYou(x: unknown): ForYouEnvelope {
	const textOrNull = (v: unknown) => v === null || typeof v === 'string'
	if (!isObj(x) || !Array.isArray(x.entries) || ![x.nextCursor, x.asOf, x.seenAt].every(textOrNull)) throw new LogicalContractError('for-you shape')
	for (const e of x.entries) {
		if (!isObj(e) || !['reply', 'mention', 'event', 'act', 'acts'].includes(e.why as string) || typeof e.arrivedAt !== 'string' || ((e.why === 'act' || e.act) && !oneOf(WORDED_ACTS, e.act)) || !(e.why === 'acts' ? isActs(e.acts) && e.yours : e.there ? isThere(e.there) : e.response ? isResponse(e.response) : isLogicalItem(e.item))) throw new LogicalContractError('for-you entry')
		if (e.yours !== null && !(isObj(e.yours) && typeof e.yours.id === 'string' && typeof e.yours.text === 'string')) throw new LogicalContractError('for-you own post')
	}
	return x as unknown as ForYouEnvelope
}

export function asStreamEvent(x: unknown): LogicalV2StreamEvent {
	if (!isV2(x)) throw new LogicalContractError('stream model')
	if (x.kind !== 'upsert' && x.kind !== 'remove' && x.kind !== 'reset') throw new LogicalContractError('stream kind')
	if (x.kind === 'upsert' && !isLogicalItem(x.item)) throw new LogicalContractError('stream upsert item')
	return x as unknown as LogicalV2StreamEvent
}

// --- Adapter: LogicalItemDto → the existing render shape ----------------------
// One adapter so every existing TimelineEntry component renders v2 items
// unchanged (the reuse rung). `publisherId` (an optional field on TimelineEntry)
// is set only for a navigable remote publisher, so a byline can link /p/:id
// instead of /u.

export function logicalToEntry(dto: LogicalItemDto): TimelineEntry {
	const a = dto.selectedAuthor
	const resolved = dto.parentResolutionState === 'resolved'
	const author: TimelineEntry['author'] =
		a.kind === 'local'
			? { id: a.id, handle: a.handle, displayName: a.displayName, kind: 'local', avatar: a.avatar ?? null }
			: { id: a.id, handle: '', displayName: a.person?.name ?? a.displayName, kind: 'remote', feedUrl: a.canonicalFeedUrl, person: a.person ?? null, logo: a.logo ?? null }
	return {
		id: dto.id,
		// Many sites make a title of the first words: they would stand there twice.
		title: dto.titleIsText ? null : dto.title,
		postKind: dto.postKind,
		act: dto.act ?? null,
		// render.ts derives HTML: markdown → local content → remote content, then
		// ALWAYS sanitizes. No second sanitizer path is introduced.
		content: dto.content ?? dto.contentMarkdown ?? '',
		contentMarkdown: dto.contentMarkdown,
		url: dto.sourceLink,
		publishedAt: dto.publishedAt,
		source: dto.origin,
		author,
		inReplyTo: dto.replyContext?.url ?? null,
		inReplyToPostId: resolved ? dto.parentLogicalItemId : null,
		inReplyToRef: dto.inReplyToRef ?? null,
		replyAddress: dto.replyAddress ?? null,
		pageCard: dto.pageCard ?? null,
		linkCard: dto.linkCard ?? null,
		event: dto.event ?? null,
		tags: dto.tags ?? [],
		byTag: dto.byTag,
		unread: dto.unread,
		copies: dto.copies,
		answersThere: dto.answersThere,
		answers: dto.answers !== undefined ? dto.answers : namedBy(dto.replyContext),
		threadRootId: dto.threadRootId,
		replyCount: dto.conversationReplyCount,
		// Phase B: the remote version-history read surface is gone, so the "edited"
		// affordance (which links to it) is local-only now.
		editedAt: dto.origin === 'local' ? dto.updatedAt : null,
		publisherId: a.kind === 'remote_publisher' && a.profileAvailable ? a.id : undefined,
		// Carried through for the live lens (D2/D3): the federated/personal tabs
		// filter on this.
		classification: dto.classification,
		...(dto.sameAs && { sameAs: dto.sameAs }),
		enclosures: dto.enclosures
	}
}

// Where core does not say it, as in the live stream: what the feed names.
const namedBy = (said: ReplyContextDto | null): TimelineEntry['answers'] => {
	if (!said?.url) return null
	const site = linkText(new URL(said.url).origin)
	return { name: said.authorLabel ?? site, from: 'web', handle: null, site, picture: null, person: false, text: said.snippet ?? '', url: said.url, address: said.url, gone: false, start: null }
}

// A placeholder thread node (an unavailable/tombstoned ancestor, spec §3.6) →
// a neutral marker entry (D11). It carries only what the flat tree needs: its
// own id, its parent id (so it nests under its parent / is found as the root),
// and the sort key. `placeholder: true` tells ReplyTree / the thread page to
// render a connective marker, never a card — so there is no author, content,
// or {@html} on it. Dropping these (the old bug) made every reply below an
// unavailable ancestor unreachable, and a placeholder ROOT falsely empty.
export function placeholderToEntry(node: Extract<ThreadNode, { kind: 'placeholder' }>): TimelineEntry {
	return {
		id: node.logicalItemId,
		title: null,
		content: '',
		url: null,
		publishedAt: node.timelineSortAt,
		source: 'remote',
		author: { id: '', handle: '', displayName: '', kind: 'remote' },
		inReplyToPostId: node.parentLogicalItemId,
		threadRootId: null,
		placeholder: true
	}
}
