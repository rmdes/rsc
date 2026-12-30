import { fail, redirect } from '@sveltejs/kit'
import type { Cookies, RequestEvent } from '@sveltejs/kit'
import { authedFetch, base, cookieHeader } from './session'
import { listSourceItems, listTombstones, refreshSource, unblockTombstone } from '#lib/logical-api.ts'
import { setFeedLinkCards } from '#lib/api.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import type { AdminSource, AdminSourceDetail } from '#lib/admin-types.ts'
import type { FeedAnswer } from '#lib/types.ts'
import { reasonText } from '#lib/feed-reasons.ts'

export type SourcePage = 'instances' | 'feeds'
type Ctx = { fetch: typeof fetch; url: URL; cookies: Cookies }
const fetcher = (e: Ctx) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))

async function read<T>(f: typeof fetch, path: string): Promise<T> {
	const res = await f(`${base()}${path}`)
	if (!res.ok) throw new Error(`${path} ${res.status}`)
	return (await res.json()) as T
}

export async function loadSources(e: Ctx, page: SourcePage) {
	const f = fetcher(e)
	const [q, cursor, open] = ['q', 'cursor', 'open'].map((k) => e.url.searchParams.get(k))
	const params = new URLSearchParams({ filter: page === 'instances' ? 'instance' : 'feed' })
	if (q) params.set('q', q)
	if (cursor) params.set('cursor', cursor)
	const [list, blocked, detail] = await Promise.all([
		read<{ items: AdminSource[]; nextCursor: string | null }>(f, `/admin/sources?${params}`),
		page === 'feeds' ? listTombstones(f) : [],
		open ? read<AdminSourceDetail>(f, `/admin/sources/${encodeURIComponent(open)}`).catch(() => null) : null
	])
	const id = detail?.source.id ?? ''
	const items = detail ? await listSourceItems(f, id) : null
	const authors = detail?.group === 'instance' ? (await read<{ items: AdminSource[]; nextCursor: string | null }>(f, `/admin/sources/${id}/members?limit=100`)) : null
	return {
		page, q, cursor, list: list.items, nextCursor: list.nextCursor,
		blocked: blocked.map((b) => ({ id: b.id, url: b.canonicalUrl, createdAt: b.createdAt })),
		missing: open !== null && detail === null,
		detail,
		posts: (items?.items ?? []).slice(0, 20).map((i) => ({ id: i.logicalItemId, at: i.timelineSortAt, text: i.title || plaintext(i.excerpt).slice(0, 120) || '(no text)' })),
		authors: authors?.items ?? [],
		moreAuthors: authors?.nextCursor != null,
		deleted: e.url.searchParams.has('deleted'),
		// One id per rendered page: sending the same form twice replays the command.
		commandId: crypto.randomUUID()
	}
}

const VERBS = ['pause', 'resume', 'quarantine', 'allow', 'approve', 'reject', 'revoke', 'block', 'unblock'] as const

const NO_VERB = 'Nothing was done. Press one of the buttons to choose.'

async function post(f: typeof fetch, path: string, body: unknown): Promise<string | null> {
	const res = await f(`${base()}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	if (res.ok) return null
	const parsed = (await res.json().catch(() => ({}))) as { error?: string } & Partial<FeedAnswer>
	// Connecting reads the address first (core's checkInstance).
	if (res.status === 422) {
		if (!parsed.choices?.length) return reasonText(parsed.reason ?? null, parsed.status ?? null)
		const feeds = parsed.choices.filter((c) => !c.reason && c.format !== 'hfeed').map((c) => c.url)
		return feeds.length ? `This is a web page. Its feeds: ${feeds.join(', ')}` : reasonText('not_a_feed', null)
	}
	return parsed.error ?? `failed (${res.status})`
}

// Returns an error text, or null when it worked. The command id is per form and per
// source, so one bulk submit is many commands that each replay on their own.
function run(f: typeof fetch, id: string, verb: string, form: FormData): Promise<string | null> {
	const commandId = `${String(form.get('commandId') ?? '')}:${id}`
	const path = `/admin/sources/${encodeURIComponent(id)}`
	if (verb === 'delete') return post(f, `${path}/delete`, { commandId, block: form.get('block') === '1' })
	if (verb === 'mode') return post(f, `${path}/attribution-mode`, { commandId, category: 'operator_policy', attributionMode: String(form.get('attributionMode')) })
	if (!(VERBS as readonly string[]).includes(verb)) return Promise.resolve('unknown action')
	return post(f, `${path}/${verb}`, { commandId, category: 'operator_policy' })
}

export const sourceActions = (page: SourcePage) => ({
	act: async (event: RequestEvent) => {
		const form = await event.request.formData()
		const verb = String(form.get('verb') ?? '')
		if (!verb) return fail(400, { error: NO_VERB })
		const error = await run(fetcher(event), String(form.get('id') ?? ''), verb, form)
		if (error) return fail(400, { error })
		if (verb !== 'delete') return { done: true }
		const params = new URLSearchParams({ deleted: '1' })
		for (const k of ['q', 'cursor']) { const v = event.url.searchParams.get(k); if (v) params.set(k, v) }
		const next = String(form.get('next') ?? '')
		if (next) params.set('open', next)
		throw redirect(303, `/admin/${page}?${params}`)
	},
	bulk: async (event: RequestEvent) => {
		const form = await event.request.formData()
		if (!form.get('verb')) return fail(400, { error: NO_VERB })
		const f = fetcher(event)
		const results: { name: string; error: string | null }[] = []
		// One at a time: each delete is one long write in core.
		for (const picked of form.getAll('pick').map(String)) {
			const [id, ...name] = picked.split('|')
			results.push({ name: name.join('|'), error: await run(f, id, String(form.get('verb') ?? ''), form) })
		}
		return { results }
	},
	connect: async (event: RequestEvent) => {
		const form = await event.request.formData()
		const error = await post(fetcher(event), '/admin/sources', { url: String(form.get('url') ?? '').trim(), attributionMode: 'aggregate', category: 'operator_policy', commandId: String(form.get('commandId') ?? '') })
		return error ? fail(400, { error }) : { done: true }
	},
	refresh: async (event: RequestEvent) => {
		const form = await event.request.formData()
		const outcome = await refreshSource(fetcher(event), String(form.get('id') ?? ''), String(form.get('commandId') ?? ''))
		if (outcome.kind === 'refused') return fail(400, { error: 'This source can’t be refreshed right now.' })
		if (outcome.kind === 'conflict') return fail(409, { error: 'Already asked. Reload the page to refresh again.' })
		return { done: true }
	},
	linkCards: async (event: RequestEvent) => {
		const form = await event.request.formData()
		if (!form.has('switches')) return fail(400, { error: 'Nothing was changed.' })
		try {
			await setFeedLinkCards(fetcher(event), String(form.get('id') ?? ''), form.has('linkCards'))
		} catch (err) {
			return fail((err as { status?: number }).status ?? 502, { error: err instanceof Error ? err.message : 'save failed' })
		}
		return { done: true }
	},
	unblockAddress: async (event: RequestEvent) => {
		const form = await event.request.formData()
		const f = fetcher(event)
		const results: { name: string; error: string | null }[] = []
		for (const picked of form.getAll('pick').map(String)) {
			const [id, ...url] = picked.split('|')
			const r = await unblockTombstone(f, id, { commandId: `${String(form.get('commandId') ?? '')}:${id}`, category: 'operator_policy' })
			results.push({ name: url.join('|'), error: r.kind === 'conflict' ? r.error : r.kind === 'unavailable' ? 'already unblocked' : null })
		}
		return { results }
	}
})
