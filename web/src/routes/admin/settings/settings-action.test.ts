import { test, expect, vi } from 'vitest'
import { actions } from './+page.server.ts'

const cookies = { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }

function saveEvent(fields: Record<string, string>, fetch: ReturnType<typeof vi.fn>) {
	return {
		request: new Request('http://x/admin/settings?/save', { method: 'POST', body: new URLSearchParams(fields) }),
		fetch,
		url: new URL('http://x/admin/settings'),
		cookies
	}
}

const numeric = { maxSubsPerUser: '500', maxRemoteItemsPerSource: '0', maxRemoteItemAgeDays: '0', feedItemLimit: '50' }
const okFetch = () => vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }))
const patchBody = (f: ReturnType<typeof okFetch>) => JSON.parse(String((f.mock.calls[0][1] as RequestInit).body))

test('save forwards only the tab fields present on the form as tabLabels/tabSubtitles partials', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
	const res = await actions.save(
		saveEvent({ ...numeric, tab_label_personal: 'My feed', tab_subtitle_public: 'All of it' }, fetch) as never
	)
	expect(res).toEqual({ saved: true })
	const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
	const body = JSON.parse(String(init.body))
	expect(body.tabLabels).toEqual({ personal: 'My feed' })
	expect(body.tabSubtitles).toEqual({ public: 'All of it' })
})

test('save omits tabLabels/tabSubtitles entirely when no tab fields are on the form (numeric-only submit stays unchanged)', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
	await actions.save(saveEvent(numeric, fetch) as never)
	const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
	const body = JSON.parse(String(init.body))
	expect(body).not.toHaveProperty('tabLabels')
	expect(body).not.toHaveProperty('tabSubtitles')
})

test('save forwards an empty tab field as "" so core clears that override', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
	await actions.save(saveEvent({ ...numeric, tab_label_local: '' }, fetch) as never)
	const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
	const body = JSON.parse(String(init.body))
	expect(body.tabLabels).toEqual({ local: '' })
})

test('save sends the switches only when the form carries them; an unchecked box means off', async () => {
	const sent = async (fields: Record<string, string>) => {
		const fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
		await actions.save(saveEvent({ ...numeric, ...fields }, fetch) as never)
		const { guestPosting, registrationOpen, approvalRequired } = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))
		return { guestPosting, registrationOpen, approvalRequired }
	}
	expect(await sent({ switches: '1', registrationOpen: 'on' })).toEqual({ guestPosting: false, registrationOpen: true, approvalRequired: false })
	expect(await sent({ switches: '1', approvalRequired: 'on' })).toEqual({ guestPosting: false, registrationOpen: false, approvalRequired: true })
	expect(await sent({})).toEqual({ guestPosting: undefined, registrationOpen: undefined, approvalRequired: undefined })
})

test('fetch history is sent when the form has it, and must be 1 to 30 days', async () => {
	const save = async (days: string) => {
		const fetch = vi.fn(async () => new Response('{}'))
		return { res: await actions.save(saveEvent({ ...numeric, fetchHistoryDays: days }, fetch) as never), calls: fetch.mock.calls as unknown as [string, RequestInit][] }
	}
	expect(JSON.parse(String((await save('30')).calls[0][1].body)).fetchHistoryDays).toBe(30)
	for (const bad of ['0', '31', '', '1.5']) {
		const { res, calls } = await save(bad)
		expect(res, bad).toMatchObject({ status: 400 })
		expect(calls).toEqual([])
	}
})

test('save forwards the site fields when the form has them, and only then', async () => {
	const fetch = okFetch()
	await actions.save(saveEvent({ ...numeric, siteName: 'River', siteDescription: '', siteImageUrl: '' }, fetch) as never)
	expect(patchBody(fetch)).toMatchObject({ siteName: 'River', siteDescription: '', siteImageUrl: '' })
	const without = okFetch()
	await actions.save(saveEvent({ ...numeric }, without) as never)
	expect(patchBody(without)).not.toHaveProperty('siteName')
})

test('link cards have a mark of their own: a form from before the box existed leaves them as they are', async () => {
	const sent = async (fields: Record<string, string>) => {
		const fetch = okFetch()
		await actions.save(saveEvent({ ...numeric, ...fields }, fetch) as never)
		return patchBody(fetch).linkCards
	}
	expect(await sent({ linkCardsSwitch: '1', linkCards: 'on' })).toBe(true)
	expect(await sent({ linkCardsSwitch: '1' })).toBe(false)
	expect(await sent({ switches: '1' })).toBeUndefined()
})

test('the palette for everybody is sent when the form has it, and only then', async () => {
	const sent = async (fields: Record<string, string>) => {
		const fetch = okFetch()
		await actions.save(saveEvent({ ...numeric, ...fields }, fetch) as never)
		return patchBody(fetch)
	}
	expect(await sent({ palette: 'nord' })).toMatchObject({ palette: 'nord' })
	expect(await sent({})).not.toHaveProperty('palette')
})
