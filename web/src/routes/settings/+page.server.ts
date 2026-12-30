import type { PageServerLoad, Actions } from './$types'
import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { getMe, getOwnProfile, importProfile, saveOwnProfile, setLinkCardsShown, updateProfile } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'
import type { ProfileInput } from '#lib/types.ts'

type Event = Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>
const fetcher = (e: Event) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))

// The profile form as typed: links are still one text, one per line.
export interface ProfileValues {
	displayName: string
	bio: string
	role: string
	pronouns: string
	place: string
	links: string
	pictureUrl: string
	removePicture: boolean
	website: string
	// The last import, failed or not: its address, and the picture address it filled in.
	tried: string
	importedPicture: string
}
// What every action here answers, so that nothing typed is lost without JavaScript.
interface Answer {
	error?: string
	field?: string
	handle?: string
	displayName?: string
	values?: ProfileValues
	draft?: { from: string; found: 'card' | 'links'; preview: string | null }
}

export const load: PageServerLoad = async (event) => {
	if (!hasSession(event.cookies)) throw redirect(303, '/')
	const { me } = await event.parent()
	const own = me && !me.isAnonymous ? await getOwnProfile(fetcher(event)).catch(() => null) : null
	return { me, profile: own?.profile ?? null, picture: own?.picture ?? null, origin: event.url.origin, saved: event.url.searchParams.has('saved'), savedCards: event.url.searchParams.get('saved') === 'cards' }
}

function typedProfile(form: FormData): ProfileValues {
	const text = (name: string) => String(form.get(name) ?? '')
	return {
		displayName: text('displayName'),
		bio: text('bio'),
		role: text('role'),
		pronouns: text('pronouns'),
		place: text('place'),
		links: text('links'),
		pictureUrl: text('pictureUrl'),
		removePicture: form.has('removePicture'),
		website: text('website').trim(),
		tried: text('tried'),
		importedPicture: text('importedPicture')
	}
}

// One page under its usual spellings, as core compares them (core/src/domain/same-page.ts).
function pageKey(link: string): string | null {
	if (!URL.canParse(link)) return null
	const u = new URL(link)
	let end = u.pathname.length
	while (u.pathname[end - 1] === '/') end--
	return `${u.host.replace(/^www\./, '')}${u.pathname.slice(0, end)}${u.search}`
}

const linesOf = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)

// The person's lines in their order, then the imported links that are not there yet.
function addLinks(typed: string, imported: string[]): string {
	const lines = linesOf(typed)
	const have = new Set(lines.map(pageKey))
	return [...lines, ...imported.filter((l) => !have.has(pageKey(l)))].join('\n')
}

// Core's own sentence and field; without a status the request never got an answer.
function refusal(err: unknown): { status: number; error: string; field?: string } {
	const { status, field, message } = err as Error & { status?: number; field?: string }
	return status ? { status, error: message, field } : { status: 500, error: 'The server could not be reached. Try again in a moment.' }
}

async function runImport(event: Event, form: FormData) {
	const values = typedProfile(form)
	const { website } = values
	if (!website) return fail<Answer>(400, { error: 'Type the address of your website first.', field: 'website', values })
	try {
		const { draft, found } = await importProfile(fetcher(event), website)
		// What the page does not say stays as typed, and its links are added to the list. Only a
		// picture address from an earlier import goes: that page is not the one shown now.
		const typedPicture = values.pictureUrl.trim() === values.importedPicture ? '' : values.pictureUrl
		const answer: Answer = {
			draft: { from: website.replace(/^https?:\/\//i, '').replace(/\/$/, ''), found, preview: draft.picturePreview },
			values: {
				displayName: draft.name || values.displayName,
				bio: draft.bio || values.bio,
				role: draft.role || values.role,
				pronouns: draft.pronouns || values.pronouns,
				place: draft.place || values.place,
				links: addLinks(values.links, draft.links),
				pictureUrl: draft.pictureUrl ?? typedPicture,
				removePicture: draft.pictureUrl ? false : values.removePicture,
				website: '',
				tried: '', // the box is empty now: whatever is in it later was newly typed
				importedPicture: draft.pictureUrl ?? ''
			}
		}
		return answer
	} catch (err) {
		const { status, error } = refusal(err)
		return fail<Answer>(status, { error, field: 'website', values: { ...values, tried: website } })
	}
}

async function runSave(event: Event, form: FormData) {
	const f = fetcher(event)
	const values = typedProfile(form)
	// A field the form did not send is left out, so that core refuses it instead of emptying it.
	const sent = <T>(name: string, value: T) => (form.has(name) ? value : undefined)
	const pictureUrl = values.removePicture ? null : values.pictureUrl.trim() || undefined // undefined is not sent
	try {
		await saveOwnProfile(f, {
			bio: sent('bio', values.bio),
			role: sent('role', values.role),
			pronouns: sent('pronouns', values.pronouns),
			place: sent('place', values.place),
			links: sent('links', linesOf(values.links)),
			pictureUrl
		} as ProfileInput)
	} catch (err) {
		const { status, ...why } = refusal(err)
		return fail<Answer>(status, { ...why, values })
	}
	// The name has a route and an hourly limit of its own, so only a change is sent.
	const displayName = values.displayName.trim()
	try {
		if (form.has('displayName') && (await getMe(f))?.user.displayName !== displayName) await updateProfile(f, { displayName })
	} catch (err) {
		const { status, error } = refusal(err)
		return fail<Answer>(status, { error: `Profile saved. Name not changed: ${error}`, field: 'displayName', values: { ...values, pictureUrl: '', removePicture: false } })
	}
	throw redirect(303, '/settings?saved')
}

export const actions = {
	import: async (event) => runImport(event, await event.request.formData()),
	saveProfile: async (event) => runSave(event, await event.request.formData()),
	// Enter without JavaScript, from whichever field: import a newly typed website, else save.
	// An address already tried stays in its box after a failure and must not stop a save.
	enter: async (event) => {
		const form = await event.request.formData()
		const { website, tried } = typedProfile(form)
		return website && website !== tried ? runImport(event, form) : runSave(event, form)
	},
	linkCards: async (event) => {
		const form = await event.request.formData()
		// An unchecked box submits nothing: the mark tells it from a form without the box.
		if (!form.has('switches')) return fail<Answer>(400, { error: 'Nothing was changed.' })
		try {
			await setLinkCardsShown(fetcher(event), form.has('linkCards'))
		} catch (err) {
			const { status, error } = refusal(err)
			return fail<Answer>(status, { error })
		}
		throw redirect(303, '/settings?saved=cards')
	},
	save: async (event) => {
		const form = await event.request.formData()
		const handle = String(form.get('handle') ?? '').trim()
		const displayName = String(form.get('displayName') ?? '').trim()
		const patch: { handle?: string; displayName?: string } = {}
		if (handle) patch.handle = handle
		if (displayName) patch.displayName = displayName
		try {
			await updateProfile(fetcher(event), patch)
		} catch (err) {
			const message = err instanceof Error ? err.message : 'update failed'
			// 409 is a taken handle; any other refusal (reserved name, hourly limit) is the user's to fix.
			const status = (err as { status?: number }).status ?? 500
			// Guests send both names at once, and core does not say which one it refused.
			const field = displayName && status !== 409 ? undefined : 'handle'
			return fail<Answer>(status === 409 ? 409 : status < 500 ? 400 : 500, { error: message, field, handle, displayName })
		}
		throw redirect(303, '/settings')
	}
} satisfies Actions
