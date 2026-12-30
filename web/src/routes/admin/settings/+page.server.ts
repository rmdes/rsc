import { fail } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '#lib/server/session.ts'
import { getAdminSettings, patchAdminSettings } from '#lib/api.ts'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = authedFetch(fetch, url.origin, cookieHeader(cookies))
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

const TAB_KEYS = ['local', 'federated', 'personal', 'public'] as const

// Only keys actually present on the submitted form are forwarded — a form with
// no "Timeline tabs" fields at all (e.g. a pre-feature caller) sends neither
// key, leaving the numeric-only PATCH shape unchanged.
function collectTabFields(form: FormData, prefix: string): Record<string, string> {
	const out: Record<string, string> = {}
	for (const key of TAB_KEYS) {
		const value = form.get(`${prefix}${key}`)
		if (value !== null) out[key] = String(value)
	}
	return out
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
			const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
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
				...Object.fromEntries(['siteName', 'siteDescription', 'siteImageUrl'].filter((k) => form.has(k)).map((k) => [k, String(form.get(k))])),
			})
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'save failed' })
		}
		return { saved: true }
	}
}
