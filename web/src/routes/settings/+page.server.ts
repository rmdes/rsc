import type { PageServerLoad, Actions } from './$types'
import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { getMe, getOwnProfile, importProfile, saveOwnProfile, updateProfile } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'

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
}
// What every action here answers, so that nothing typed is lost without JavaScript.
interface Answer {
	error?: string
	field?: string
	handle?: string
	displayName?: string
	website?: string
	values?: ProfileValues
	draft?: { from: string; found: 'card' | 'links'; preview: string | null }
}

export const load: PageServerLoad = async (event) => {
	if (!hasSession(event.cookies)) throw redirect(303, '/')
	const { me } = await event.parent()
	const own = me && !me.isAnonymous ? await getOwnProfile(fetcher(event)).catch(() => null) : null
	return { me, profile: own?.profile ?? null, picture: own?.picture ?? null, origin: event.url.origin, saved: event.url.searchParams.has('saved') }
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
		removePicture: form.has('removePicture')
	}
}

// Core's own sentence and field; without a status the request never got an answer.
function refusal(err: unknown): { status: number; error: string; field?: string } {
	const { status, field, message } = err as Error & { status?: number; field?: string }
	return status ? { status, error: message, field } : { status: 500, error: 'The server could not be reached. Try again in a moment.' }
}

async function runImport(event: Event, form: FormData) {
	const values = typedProfile(form)
	const website = String(form.get('website') ?? '').trim()
	if (!website) return fail<Answer>(400, { error: 'Type the address of your website first.', field: 'website', values })
	try {
		const { draft, found } = await importProfile(fetcher(event), website)
		// What the page does not say stays as typed: an import only adds.
		const answer: Answer = {
			draft: { from: website.replace(/^https?:\/\//i, '').replace(/\/$/, ''), found, preview: draft.picturePreview },
			values: {
				displayName: draft.name || values.displayName,
				bio: draft.bio || values.bio,
				role: draft.role || values.role,
				pronouns: draft.pronouns || values.pronouns,
				place: draft.place || values.place,
				links: draft.links.join('\n') || values.links,
				pictureUrl: draft.pictureUrl ?? values.pictureUrl,
				removePicture: draft.pictureUrl ? false : values.removePicture
			}
		}
		return answer
	} catch (err) {
		const { status, error } = refusal(err)
		return fail<Answer>(status, { error, field: 'website', website, values })
	}
}

async function runSave(event: Event, form: FormData) {
	const f = fetcher(event)
	const values = typedProfile(form)
	const { bio, role, pronouns, place } = values
	const links = values.links.split('\n').map((l) => l.trim()).filter(Boolean)
	const pictureUrl = values.removePicture ? null : values.pictureUrl.trim() || undefined // undefined is not sent
	try {
		await saveOwnProfile(f, { bio, role, pronouns, place, links, pictureUrl })
	} catch (err) {
		const { status, ...why } = refusal(err)
		return fail<Answer>(status, { ...why, values })
	}
	// The name has a route and an hourly limit of its own, so only a change is sent.
	const displayName = values.displayName.trim()
	try {
		if ((await getMe(f))?.user.displayName !== displayName) await updateProfile(f, { displayName })
	} catch (err) {
		const { status, error } = refusal(err)
		return fail<Answer>(status, { error: `Profile saved. Name not changed: ${error}`, field: 'displayName', values: { ...values, pictureUrl: '', removePicture: false } })
	}
	throw redirect(303, '/settings?saved')
}

export const actions = {
	import: async (event) => runImport(event, await event.request.formData()),
	saveProfile: async (event) => runSave(event, await event.request.formData()),
	// Enter in a text field: both buttons share one form, so that an import keeps what was typed.
	enter: async (event) => {
		const form = await event.request.formData()
		return String(form.get('website') ?? '').trim() ? runImport(event, form) : runSave(event, form)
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
