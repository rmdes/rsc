import { fail } from '@sveltejs/kit'
import { base, fetcher } from '#lib/server/session.ts'
import { TABS } from '#lib/tabs.ts'
import { errorMessage, getAdminSettings, patchAdminSettings } from '#lib/api.ts'
import type { RequestEvent } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = fetcher({ fetch, url, cookies })
	return { settings: await getAdminSettings(f) }
}

function parseNonNegativeInt(raw: FormDataEntryValue | null, field: string): number {
	const value = Number(String(raw ?? '').trim())
	if (!Number.isInteger(value) || value < 0) throw new Error(`${field} must be an integer ≥ 0`)
	return value
}

// feedItemLimit has no "0 means unlimited" meaning (unlike the three fields
// above) — core rejects anything below 1, so it gets its own minimum-1 parser
// rather than loosening parseNonNegativeInt for everyone else.
function parsePositiveInt(raw: FormDataEntryValue | null, field: string): number {
	const value = Number(String(raw ?? '').trim())
	if (!Number.isInteger(value) || value < 1) throw new Error(`${field} must be an integer ≥ 1`)
	return value
}

// Only keys actually present on the submitted form are forwarded — a form with
// no "Timeline tabs" fields at all (e.g. a pre-feature caller) sends neither
// key, leaving the numeric-only PATCH shape unchanged.
function collectTabFields(form: FormData, prefix: string): Record<string, string> {
	const out: Record<string, string> = {}
	for (const key of TABS) {
		const value = form.get(`${prefix}${key}`)
		if (value !== null) out[key] = String(value)
	}
	return out
}

async function sendIcon(event: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>, init: RequestInit) {
	const res = await fetcher(event)(`${base()}/admin/site-icon`, init).catch(() => null)
	return res?.ok ? { iconSaved: true } : fail(res?.status ?? 503, { iconError: res ? await errorMessage(res, 'That did not work.') : 'The server could not be reached. Try again in a moment.' })
}

export const actions: Actions = {
	save: async (event) => {
		const form = await event.request.formData()
		let maxSubsPerUser: number, maxRemoteItemsPerSource: number, maxRemoteItemAgeDays: number, feedItemLimit: number
		try {
			maxSubsPerUser = parseNonNegativeInt(form.get('maxSubsPerUser'), 'maxSubsPerUser')
			maxRemoteItemsPerSource = parseNonNegativeInt(form.get('maxRemoteItemsPerSource'), 'maxRemoteItemsPerSource')
			maxRemoteItemAgeDays = parseNonNegativeInt(form.get('maxRemoteItemAgeDays'), 'maxRemoteItemAgeDays')
			feedItemLimit = parsePositiveInt(form.get('feedItemLimit'), 'feedItemLimit')
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'invalid input' })
		}
		const history = form.get('fetchHistoryDays')
		if (history !== null && !/^([1-9]|[12]\d|30)$/.test(String(history).trim())) return fail(400, { error: 'Fetch history must be 1 to 30 days' })
		const pictures: Record<string, number> = {}
		for (const [name, words, min, max] of [['picturesPerPost', 'Pictures in one post', 0, 10], ['pictureMaxMb', 'Largest upload', 1, 10], ['pictureSpaceMb', 'Space for each member', 1, 100_000]] as const) {
			const raw = form.get(name)
			if (raw === null) continue
			const n = String(raw).trim() === '' ? NaN : Number(raw)
			if (!Number.isInteger(n) || n < min || n > max) return fail(400, { error: `${words} must be ${min} to ${max}` })
			pictures[name] = n
		}
		const tabLabels = collectTabFields(form, 'tab_label_')
		const tabSubtitles = collectTabFields(form, 'tab_subtitle_')
		try {
			const f = fetcher(event)
			await patchAdminSettings(f, {
				maxSubsPerUser,
				maxRemoteItemsPerSource,
				maxRemoteItemAgeDays,
				feedItemLimit,
				...pictures,
				...(history === null ? {} : { fetchHistoryDays: Number(history) }),
				...(form.has('switches') ? { guestPosting: form.has('guestPosting'), registrationOpen: form.has('registrationOpen'), approvalRequired: form.has('approvalRequired') } : {}),
				// A mark of its own: a page opened before this box existed must not switch cards off.
				...(form.has('linkCardsSwitch') ? { linkCards: form.has('linkCards') } : {}),
				...(Object.keys(tabLabels).length ? { tabLabels } : {}),
				...(Object.keys(tabSubtitles).length ? { tabSubtitles } : {}),
				...Object.fromEntries(['siteName', 'siteDescription', 'siteImageUrl', 'palette'].filter((k) => form.has(k)).map((k) => [k, String(form.get(k))])),
			})
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'save failed' })
		}
		return { saved: true }
	},
	// A form of its own: the one above is one JSON request and takes no file.
	icon: async (event) => {
		const file = (await event.request.formData()).get('icon')
		if (!(file instanceof File) || !file.size) return fail(400, { iconError: 'Choose a picture first.' })
		return sendIcon(event, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() })
	},
	removeIcon: (event) => sendIcon(event, { method: 'DELETE' })
}
