// Logical-v2 Core client (server-only — uses $env). Every function validates
// the `model: 'logical-v2'` envelope and FAILS CLOSED (throws LogicalContractError)
// on any mismatch — it never falls back to or casts a v1 shape (spec §5.6 carve 2).

import { base } from '#lib/server/session.ts'
import type { Goer } from './events.ts'
import { isWeb } from './link.ts'
import type { FromThere } from './networks.ts'
import type { AnsweredResponse, Row, ThreadReply, ThreadResponses, TimelineEntry } from './types.ts'
import { asLogicalTimeline, asLogicalThread, asLogicalHistory, asForYou, logicalToEntry, placeholderToEntry, threadResponses, answeredResponse, fromThere, rowsOf, goersOf, LogicalContractError, type TimelineLens, type LogicalHistoryEnvelope, type ForYouEntryDto, type AdminItemDetail, type AdminSourceItemRow, type ItemAuditEvent, type TombstoneView } from './logical-types.ts'

// Exactly one lens selector (spec §3.5). Built with encodeURIComponent, never
// URLSearchParams (the cursor wire format `<ts>~<id>` mangles under form-encoding).
export interface V2Lens {
	origin?: 'local'
	followedBy?: string
	author?: string
	publisher?: string
	federated?: true
	tag?: string // alone, or with author or publisher
	channel?: string // of whoever asks
}

function timelineUrl(opts: V2Lens & { before?: string }): string {
	const url = new URL(`${base()}/timeline`)
	const p: string[] = []
	if (opts.tag) p.push(`tag=${encodeURIComponent(opts.tag)}`)
	if (opts.origin) p.push(`origin=${opts.origin}`)
	if (opts.followedBy) p.push(`followed_by=${encodeURIComponent(opts.followedBy)}`)
	if (opts.author) p.push(`author=${encodeURIComponent(opts.author)}`)
	if (opts.publisher) p.push(`publisher=${encodeURIComponent(opts.publisher)}`)
	if (opts.federated) p.push('federated=true')
	if (opts.channel) p.push(`channel=${encodeURIComponent(opts.channel)}`)
	if (opts.before) p.push(`before=${encodeURIComponent(opts.before)}`)
	if (p.length) url.search = p.join('&')
	return url.toString()
}

export interface V2TimelinePage {
	lens: TimelineLens
	entries: TimelineEntry[]
	nextCursor: string | null
	journalCursor: string
	asOf: string | null // in what one follows oneself: up to when the page is complete
}

export async function getLogicalTimeline(f: typeof fetch, opts: V2Lens & { before?: string }): Promise<V2TimelinePage> {
	const res = await f(timelineUrl(opts))
	if (!res.ok) throw new Error(`timeline ${res.status}`)
	const env = asLogicalTimeline(await res.json())
	return { lens: env.lens, entries: env.timeline.map(logicalToEntry), nextCursor: env.nextCursor, journalCursor: env.journalCursor, asOf: env.asOf ?? null }
}

// SECONDARY rivers ONLY — the /u author page and the /following follows-management
// page, where an independently-valid rest-of-page must still render. A v2 contract
// violation discards the river to empty (the malformed payload is NOT rendered and
// NEVER cast to v1); a network failure (non-200) still propagates so the page can
// degrade to coreDown. The PRIMARY home river does NOT use this: it calls
// getLogicalTimeline directly (the throwing variant) so a contract violation THROWS
// and fails the whole page closed to coreDown, rather than rendering a misleading
// empty v2 timeline (spec §5.6 carve 2; tested in page.load.test.ts).
export async function getLogicalRiverOrEmpty(f: typeof fetch, opts: V2Lens & { before?: string }): Promise<{ lens: TimelineLens | null; entries: TimelineEntry[]; nextCursor: string | null; journalCursor: string | null }> {
	try {
		const page = await getLogicalTimeline(f, opts)
		return { lens: page.lens, entries: page.entries, nextCursor: page.nextCursor, journalCursor: page.journalCursor }
	} catch (e) {
		// A contract violation (spec §5.6 carve 2) discards the river to empty and
		// yields NO snapshot cursor (the live stream stays closed until a reload
		// gets a valid envelope) — never a v1 cast.
		if (e instanceof LogicalContractError) return { lens: null, entries: [], nextCursor: null, journalCursor: null }
		throw e
	}
}

export interface V2Thread {
	rootId: string | null
	entries: TimelineEntry[] // empty only for a deleted post that nothing hangs from
	deleted: boolean
	responses: ThreadResponses
	webmentionEndpoint: string | null
	answering: AnsweredResponse | null
	rows: Row[]
	there: FromThere | null
	goes: Goer[] | null // to the event that was asked for
}

export async function getLogicalThread(f: typeof fetch, id: string): Promise<V2Thread | null> {
	const res = await f(`${base()}/post/${encodeURIComponent(id)}/thread`)
	if (res.status === 404) return null
	// What hangs from a deleted post is still a conversation.
	const deleted = res.status === 410
	if (!res.ok && !deleted) throw new Error(`thread ${res.status}`)
	const env = asLogicalThread(await res.json())
	if (env.nodes.length === 0 && !deleted) return null
	// Placeholders are neutral connective markers (an unavailable ancestor): each
	// flows through as a marker entry keyed off its parent id, so the flat
	// ReplyTree nests its reply subtree under it and renders "post unavailable"
	// instead of a card (D11). Dropping them here orphaned every reply below a
	// gap and made a placeholder-rooted thread falsely empty.
	const entries = env.nodes.map((n) => (n.kind === 'item' ? logicalToEntry(n.item) : placeholderToEntry(n)))
	const endpoint = env.webmentionEndpoint
	return {
		rootId: env.rootId, entries, deleted,
		responses: threadResponses(env.responses),
		webmentionEndpoint: typeof endpoint === 'string' && isWeb(endpoint) ? endpoint : null,
		answering: answeredResponse(env.answering),
		rows: rowsOf(env.rows),
		there: fromThere(env.fromNetworks),
		goes: goersOf(env.goes)
	}
}

export async function getLogicalHistory(f: typeof fetch, id: string): Promise<LogicalHistoryEnvelope | null> {
	const res = await f(`${base()}/posts/${encodeURIComponent(id)}/revisions`)
	if (res.status === 404) return null
	if (!res.ok) throw new Error(`revisions ${res.status}`)
	return asLogicalHistory(await res.json())
}

// The member's own page: `f` carries the session. The status is for who may not read it.
export interface ForYouPage {
	entries: (Pick<ForYouEntryDto, 'why' | 'arrivedAt' | 'yours' | 'there'> & { post: TimelineEntry | null; response: ThreadReply | null })[]
	nextCursor: string | null
	asOf: string | null
	seenAt: string | null
}
export async function getForYou(f: typeof fetch, before: string | null): Promise<ForYouPage> {
	const res = await f(`${base()}/me/for-you${before ? `?before=${encodeURIComponent(before)}` : ''}`)
	if (!res.ok) throw Object.assign(new Error(`for-you ${res.status}`), { status: res.status })
	const { entries, nextCursor, asOf, seenAt } = asForYou(await res.json())
	return { entries: entries.map(({ item, ...e }) => ({ ...e, post: item && logicalToEntry(item) })), nextCursor, asOf, seenAt }
}

// --- Admin acquisition operations (spec §6.2-6.3) — run/status only -----------
// The v2 admin refresh + run/job reads that back the /admin/sources/[sourceId]
// console. These are admin-only, same-origin envelopes carrying model:'logical-v2';
// unlike the ordinary read surfaces above they are NOT rendered through the
// sanitizer, so they carry no {@html} risk. Types are defined here (server-only)
// rather than in the pure logical-types twin: no browser bundle imports them.

export interface AdminReconciliationCounters {
	reconciled: number; conflicted: number; pending: number; processing: number; retrying: number; failed: number
	failedByCategory: { operationalExhausted: number; invariantOrDataFailure: number }
}
export interface AdminRunProjection {
	model: 'logical-v2'
	runId: string
	sourceId: string
	status: 'terminal' | 'processing'
	fetch: { outcome: 'pending' | 'not_modified' | 'parsed' | 'completed_truncated' | 'redirect_conflict' | 'operational_failure' | 'cancelled' | 'superseded' | 'policy_rejected' }
	reconciliation: AdminReconciliationCounters
}
export interface AdminJobSummary {
	jobId: string
	createdAt: string
	status: 'pending' | 'processing' | 'retrying' | 'reconciled' | 'conflicted' | 'failed'
	attempts: number
	nextAttemptAt: string | null
	failureCategory: 'operational_exhausted' | 'invariant_or_data_failure' | null
	diagnostic: string | null
}
export interface AdminPage<T> {
	model: 'logical-v2'
	items: T[]
	nextCursor: string | null
}

// The refresh outcome (spec §6.2): 200 or 202 → started, 404 → refused (a
// paused/blocked/unknown source; NEUTRAL — no run and no evidence leaks), 409 →
// conflict (a reused commandId with a mismatched [command,sourceId,actor]).
export type RefreshOutcome = { kind: 'started' | 'refused' | 'conflict' }

export async function refreshSource(f: typeof fetch, sourceId: string, commandId: string): Promise<RefreshOutcome> {
	// commandId travels ONLY as the JSON body field (spec §6.2, review rev 1 C4) —
	// no Idempotency-Key header. The stable id is minted server-side and retained
	// across retry so a resubmit replays the original run rather than starting a new one.
	const res = await f(`${base()}/admin/sources/${encodeURIComponent(sourceId)}/refresh`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ commandId })
	})
	if (res.status === 404) return { kind: 'refused' } // neutral refusal — never read the body (no evidence)
	if (res.status === 409) return { kind: 'conflict' }
	if (!res.ok) throw new Error(`refresh ${res.status}`)
	return { kind: 'started' }
}

export async function listSourceRuns(f: typeof fetch, sourceId: string, before?: string | null): Promise<AdminPage<AdminRunProjection>> {
	const q = before ? `?before=${encodeURIComponent(before)}` : ''
	const res = await f(`${base()}/admin/sources/${encodeURIComponent(sourceId)}/runs${q}`)
	if (!res.ok) throw new Error(`runs ${res.status}`)
	return (await res.json()) as AdminPage<AdminRunProjection>
}

export async function listRunJobs(f: typeof fetch, runId: string, before?: string | null): Promise<AdminPage<AdminJobSummary>> {
	const q = before ? `?before=${encodeURIComponent(before)}` : ''
	const res = await f(`${base()}/admin/acquisition-runs/${encodeURIComponent(runId)}/jobs${q}`)
	if (!res.ok) throw new Error(`jobs ${res.status}`)
	return (await res.json()) as AdminPage<AdminJobSummary>
}

// --- V3 moderation review APIs (Task 8 contract) ------------------------------
// The four bounded reads + four mutations behind the item-review / source-detail /
// tombstone surfaces. Like the acquisition reads above, admin-only same-origin
// envelopes are CAST (not fail-closed-validated) — raw evidence rides through as
// bounded escaped text, never rendered HTML. A neutral 404 body is NEVER read.

export async function getAdminItemDetail(f: typeof fetch, id: string): Promise<AdminItemDetail | null> {
	const res = await f(`${base()}/admin/items/${encodeURIComponent(id)}`)
	if (res.status === 404) return null // neutral not-found — never read the body
	if (!res.ok) throw new Error(`item ${res.status}`)
	return (await res.json()) as AdminItemDetail
}

export async function listItemAudit(f: typeof fetch, id: string, before?: string | null): Promise<AdminPage<ItemAuditEvent>> {
	const q = before ? `?before=${encodeURIComponent(before)}` : ''
	const res = await f(`${base()}/admin/items/${encodeURIComponent(id)}/audit${q}`)
	if (!res.ok) throw new Error(`item-audit ${res.status}`)
	return (await res.json()) as AdminPage<ItemAuditEvent>
}

export interface SourceItemsPage {
	model: 'logical-v2'
	items: AdminSourceItemRow[]
	nextCursor: string | null
}
export async function listSourceItems(f: typeof fetch, sourceId: string, before?: string | null): Promise<SourceItemsPage> {
	const q = before ? `?before=${encodeURIComponent(before)}` : ''
	const res = await f(`${base()}/admin/sources/${encodeURIComponent(sourceId)}/items${q}`)
	if (!res.ok) throw new Error(`source-items ${res.status}`)
	return (await res.json()) as SourceItemsPage
}

// Unpaginated; read `.tombstones`, never a bare array (every envelope carries model).
export async function listTombstones(f: typeof fetch): Promise<TombstoneView[]> {
	const res = await f(`${base()}/admin/tombstones`)
	if (!res.ok) throw new Error(`tombstones ${res.status}`)
	const body = (await res.json()) as { tombstones?: TombstoneView[] }
	return body.tombstones ?? []
}

export interface ModBody {
	commandId: string
	category: string
	note?: string
}
// The disposition table (Task 8): 200 applied/purged/unblocked; 404 → neutral
// 'unavailable' (uniform, never surfaced); 409 → a distinct state-conflict body
// (local origin / not applicable / source not blocked / idempotency conflict) that
// IS a legitimate fact for an admin, so its message is surfaced verbatim.
export type ModOutcome = { kind: 'applied' } | { kind: 'unavailable' } | { kind: 'conflict'; error: string }

async function postModeration(f: typeof fetch, url: string, body: ModBody): Promise<ModOutcome> {
	const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	if (res.ok) return { kind: 'applied' }
	if (res.status === 404) return { kind: 'unavailable' } // neutral — the body is never read
	if (res.status === 409) {
		let error = 'conflict'
		try {
			const parsed = (await res.json()) as { error?: unknown }
			if (typeof parsed.error === 'string') error = parsed.error
		} catch {
			// non-JSON — keep the generic label
		}
		return { kind: 'conflict', error }
	}
	throw new Error(`moderation ${res.status}`)
}

export const hideItem = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/items/${encodeURIComponent(id)}/hide`, body)
export const restoreItem = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/items/${encodeURIComponent(id)}/restore`, body)
export const unblockTombstone = (f: typeof fetch, id: string, body: ModBody) => postModeration(f, `${base()}/admin/tombstones/${encodeURIComponent(id)}/unblock`, body)
