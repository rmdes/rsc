import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import sanitizeHtml from 'sanitize-html'
import { cut } from '@rsc/render/src/card-text.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { actOnResponse, addSenderRule, listResponses, removeSenderRule, saveResponseSettings, type ResponsesBase } from '#lib/api.ts'
import { isWeb } from '#lib/link.ts'
import { STATES, type ListedResponse, type Place, type ResponsesAnswer, type SeenResponse } from '#lib/responses.ts'
import { renderPostHtml } from './render.ts'
import { authedFetch, cookieHeader } from './session.ts'

type Event = Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>
export const fetcher = (e: Event) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))

export function placeOf(url: URL): Place {
	const param = (name: string) => url.searchParams.get(name) ?? undefined
	return { state: STATES.find((s) => s === param('state')) ?? 'waiting', q: param('q'), cursor: param('cursor') }
}

// The host in its ASCII form, and no user name: "https://bank.example@evil.example/" is evil.example.
function address(href: string): string {
	const u = new URL(href)
	u.username = u.password = ''
	return u.href
}

// What a visitor will get to see once it is shown, taken apart into plain text: a moderator
// decides about the links and pictures too. It reads what comes out of the gate.
function takeApart(content: string): Pick<ListedResponse, 'text' | 'links' | 'pictures'> {
	const html = renderPostHtml({ content, source: 'remote' })
	const links = new Set<string>(), pictures = new Set<string>()
	// Used as a parser only: its output is thrown away.
	sanitizeHtml(html, {
		allowedTags: false,
		allowedAttributes: false,
		allowVulnerableTags: true, // else it warns on the server's log, twice for each response
		onOpenTag: (tag, { href, src }) => {
			if (tag === 'a' && isWeb(href)) links.add(address(href))
			if (tag === 'img' && isWeb(src)) pictures.add(address(src))
		}
	})
	return { text: plaintext(html), links: [...links], pictures: [...pictures] }
}

// The post is a member's: markdown.
const excerpt = (postText: string): string => cut(plaintext(renderPostHtml({ content: postText, source: 'local' })), 120) || '(no text)'

// The page gets text only: a stranger's HTML does not leave the server.
export async function loadResponses(event: Event, base: ResponsesBase, at: Place): Promise<{ items: ListedResponse[]; nextCursor: string | null }> {
	const { items, nextCursor } = await listResponses(fetcher(event), base, at)
	return {
		items: items.map(({ content, postText, ...r }) => ({ ...r, ...takeApart(content), postText: excerpt(postText) })),
		nextCursor
	}
}

const REFUSED: Record<string, string> = {
	changed: 'This response changed. Look again.',
	admin: 'Decided by an administrator.',
	'blocked-by-you': 'You block this sender. Lift the block first.',
	'blocked-by-admin': 'An administrator blocks this sender.',
	'blocked-by-member': 'This member blocks this sender.',
	'no-author': 'This response names no author. Block the site instead.',
	unknown: 'This response is gone.',
	'unknown rule': 'That rule is already gone.'
}
const NO_VERB = 'Nothing was done. Press one of the buttons to choose.'

const DONE: Record<string, (r: SeenResponse) => string> = {
	approve: (r) => {
		const sender = `${r.named ? r.name : 'pages without an author'} on ${r.site}`
		if (r.reach === 'later') return `Shown. Later responses from ${sender} appear directly.`
		if (r.reach === 'now') return `Shown, with what else waited from ${sender}.`
		if (r.reach === 'members') return `Shown. Other responses from ${sender} appear directly for members who accept them.`
		return DONE.show(r)
	},
	hide: (r) => `Hidden: the response from ${r.name} on ${r.site}.`,
	show: (r) => `Shown: the response from ${r.name} on ${r.site}.`,
	'block-person': (r) => `Blocked ${r.name}. Their responses are hidden.`,
	'block-site': (r) => blocked(r.site)
}
const blocked = (site: string) => `Blocked ${site}. Responses from it are hidden.`

// The host core takes from what was typed: "https://www.example.com/x" is about all of
// example.com (siteOf in core/src/webmentions/rules.ts).
function hostOf(typed: string): string {
	const address = typed.includes('://') ? typed : `https://${typed}`
	return URL.canParse(address) ? new URL(address).hostname.replace(/^www\.(?=.*\.)/, '') : typed
}

// One call to core, and what the page says after it.
async function run(work: Promise<unknown>, answer: ResponsesAnswer & { done: string }) {
	const { done, ...where } = answer
	try {
		await work
		return { at: where.at, done } satisfies ResponsesAnswer
	} catch (err) {
		const { status, message } = err as Error & { status?: number }
		if (status === 401) throw redirect(303, '/login')
		// Without a status the request never got an answer.
		return fail<ResponsesAnswer>(status ?? 500, { ...where, error: status ? (REFUSED[message] ?? message) : 'The server could not be reached. Try again in a moment.' })
	}
}

export const saveSettings = (event: Event, base: ResponsesBase, body: Parameters<typeof saveResponseSettings>[2]) =>
	run(saveResponseSettings(fetcher(event), base, body), { at: 'mode', done: 'Saved.' })

function seenResponse(raw: FormDataEntryValue | null): SeenResponse | null {
	try {
		const r = JSON.parse(String(raw)) as SeenResponse | null
		return typeof r?.id === 'string' && typeof r.changedAt === 'string' ? r : null
	} catch {
		return null
	}
}

// The same actions for a member on their own posts and for the admin on all: core decides by `base`.
export function makeResponseActions(base: ResponsesBase) {
	return {
		act: async (event: RequestEvent) => {
			const form = await event.request.formData()
			const verb = String(form.get('verb') ?? '')
			const r = seenResponse(form.get('response'))
			if (!r || !Object.hasOwn(DONE, verb)) return fail<ResponsesAnswer>(400, { at: 'list', error: NO_VERB })
			return run(actOnResponse(fetcher(event), base, r.id, verb, r.changedAt), { at: 'list', id: r.id, done: DONE[verb](r) })
		},
		addRule: async (event: RequestEvent) => {
			const form = await event.request.formData()
			const verb = form.get('verb')
			const site = String(form.get('site') ?? '').trim()
			// Enter in the field arrives without a verb (EnterGuard.svelte).
			if (verb !== 'allow' && verb !== 'block') return fail<ResponsesAnswer>(400, { at: 'rules', site, error: NO_VERB })
			return run(addSenderRule(fetcher(event), base, verb, site), { at: 'rules', site, done: verb === 'allow' ? `Allowed ${hostOf(site)}.` : blocked(hostOf(site)) })
		},
		removeRule: async (event: RequestEvent) => {
			const form = await event.request.formData()
			return run(removeSenderRule(fetcher(event), base, String(form.get('id') ?? '')), { at: 'rules', done: `Removed ${form.get('what') ?? 'the rule'}.` })
		}
	}
}
