import { base } from '#lib/server/session.ts'
import type { EventInfo, Rsvp } from './events.ts'
import type { AllowedApp, AppAsks } from './apps.ts'
import type { PictureLimits, NamedPerson, FeedAnswer, OwnerFollowingView, OwnProfile, PageCardInfo, ProfileDraft, ProfileInput, PublicFollowingEntry, TimelineEntry } from './types.ts'
import type { ActName, Numbers } from './acts.ts'
import type { Channels, FollowKind, SharedChannel } from './channels.ts'
import type { AuditCategory } from './logical-types.ts'
import { place, type Mode, type ModeratedResponse, type Place, type SenderRule } from './responses.ts'
import { isWeb } from './link.ts'
import { isNetwork, type AnswersMode, type BlockedThere, type Connections, type LeftCopy, type ListedForAdmin, type MemberAnswers, type Network, type OwnCopy } from './networks.ts'
import type { PersonCard } from './person-card.ts'

export async function errorMessage(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown }
		if (typeof body.error === 'string') return body.error
	} catch {
		// non-JSON body — use the fallback
	}
	return fallback
}

export interface Peer {
	handle: string
	displayName: string
	feedUrl: string | null
}

// Textcasting peers: remote feeds whose items carry source:markdown — the
// instances this one verifiably interops/threads with.
export async function getPeers(f: typeof fetch): Promise<Peer[]> {
	const res = await f(`${base()}/peers`)
	if (!res.ok) throw new Error(await errorMessage(res, `peers ${res.status}`))
	return (await res.json()).peers
}

// What a member follows, and the channels on their profile.
export async function getFollowing(f: typeof fetch, handle: string): Promise<{ following: PublicFollowingEntry[]; channels: SharedChannel[] }> {
	const res = await f(`${base()}/users/${encodeURIComponent(handle)}/follows`)
	if (!res.ok) throw new Error(await errorMessage(res, `following ${res.status}`))
	return { channels: [], ...(await res.json()) }
}

// Someone on a site connected both ways, as core has them stored; null when it has nobody of
// that name there. Asked without cookies, as anybody.
export async function getPersonThere(f: typeof fetch, site: string, handle: string): Promise<Omit<PersonCard, 'source' | 'following'> | null> {
	const res = await f(`${base()}/people/${encodeURIComponent(site)}/${encodeURIComponent(handle)}`, { credentials: 'omit' })
	if (res.status === 404) return null
	if (!res.ok) throw new Error(await errorMessage(res, `person ${res.status}`))
	const { origin, ...person } = (await res.json()) as Omit<PersonCard, 'source' | 'following' | 'profile'> & { origin: string }
	const link = isWeb(person.link) ? person.link : null
	return { ...person, link, verified: link !== null && person.verified, profile: `${origin}/u/${person.handle}` }
}

// null ⇒ the handle does not resolve (core 404) — the caller renders not-found;
// any other non-ok still throws (a core problem, not a missing user).
export async function getHandleStats(f: typeof fetch, handle: string): Promise<{ posts: number; followers: number; following: number; feeds: number; channels?: Pick<SharedChannel, 'name' | 'opml'>[]; kind: 'local' | 'remote'; displayName?: string; profile?: OwnProfile } | null> {
	const res = await f(`${base()}/users/${encodeURIComponent(handle)}/stats`)
	if (res.status === 404) return null
	if (!res.ok) throw new Error(await errorMessage(res, `stats ${res.status}`))
	return res.json()
}

export async function addFollow(f: typeof fetch, target: string): Promise<void> {
	const res = await f(`${base()}/me/follows`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ handle: target })
	})
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `addFollow ${res.status}`)), { status: res.status })
}

export async function removeFollow(f: typeof fetch, target: string): Promise<void> {
	const res = await f(`${base()}/me/follows/${encodeURIComponent(target)}`, { method: 'DELETE' })
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `removeFollow ${res.status}`)), { status: res.status })
}

// Uploaded before (lib/server/pictures.ts). For an edit the whole new list; left out, no change.
export interface PictureRef { id: string; alt: string }
// Which networks get a copy. member: who opened the form; form: its id, one copy for each.
export interface CopiesInput { to: string[]; form: string; member: string }
// missed: ticked, but this browser is no longer connected to that network.
// What an act is about: a post here, the card core made of a page, or the address of one it could not read.
export type Target = { post: string } | { card: string } | { url: string }
// before: it had arrived already (once). Without an id it went to review some time, and may be public by now.
export interface CreatedPost { held: boolean; id: string | null; missed: Network[]; before?: true }
export async function createPost(f: typeof fetch, input: { content: string; title?: string; event?: EventInfo; inReplyTo?: string; answers?: string; answerThere?: string; replyPage?: { card: string } | { url: string }; quote?: string; act?: { does: ActName | 'quote' | 'rsvp'; answer?: Rsvp } & Target; pictures?: PictureRef[]; copies?: CopiesInput; once?: string }): Promise<CreatedPost> {
	const res = await f(`${base()}/posts`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(input)
	})
	if (!res.ok) throw await refused(res, 'createPost')
	const body = (await res.json().catch(() => null)) as { post?: { id?: string }; missed?: unknown; before?: unknown } | null
	if (body?.before) return { before: true, held: false, id: body.post?.id ?? null, missed: [] }
	const missed = Array.isArray(body?.missed) ? body.missed.filter(isNetwork) : []
	return res.status === 202 ? { held: true, id: null, missed } : { held: false, id: body?.post?.id ?? null, missed }
}

// With core's `code`, where it gives one.
async function refused(res: Response, what: string): Promise<Error> {
	const { error, code, id } = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown; id?: unknown }
	return Object.assign(new Error(typeof error === 'string' ? error : `${what} ${res.status}`), { status: res.status, code, id })
}

// Whether a post that was sent with this number arrived.
export const posted = (f: typeof fetch, key: string) => call<{ known: boolean; id?: string | null }>(f, 'GET', `/me/posted/${encodeURIComponent(key)}`)

const post = (body: object): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// The tags the reader follows, of everybody or only of one member or feed. Nobody else can ask.
export interface FollowedTag { tag: string; author: { id: string; handle: string; displayName: string } | null; publisher: { id: string; displayName: string } | null }
export async function getTags(f: typeof fetch): Promise<FollowedTag[]> {
	const res = await f(`${base()}/me/tags`)
	if (!res.ok) throw await refused(res, 'tags')
	return ((await res.json()) as { tags: FollowedTag[] }).tags
}
export async function setTag(f: typeof fetch, input: { tag: string; author?: string; publisher?: string; on: boolean }): Promise<void> {
	const res = await f(`${base()}/me/tags`, post(input))
	if (!res.ok) throw await refused(res, 'tags')
}

// --- channels and what was read ---

const asked = async (f: typeof fetch, method: string, path: string, body?: unknown): Promise<Response> => {
	const res = await f(`${base()}/me/${path}`, { method, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
	if (!res.ok) throw await refused(res, path)
	return res
}
export async function getChannels(f: typeof fetch): Promise<Channels> {
	const mine = (await (await asked(f, 'GET', 'channels')).json()) as Partial<Channels>
	if (!Array.isArray(mine.channels) || !Array.isArray(mine.follows)) throw new Error('no channels')
	return mine as Channels
}
export const addChannel = async (f: typeof fetch, name: string): Promise<{ id: string }> => (await asked(f, 'POST', 'channels', { name })).json()
export const renameChannel = async (f: typeof fetch, id: string, name: string): Promise<void> => void (await asked(f, 'PATCH', `channels/${encodeURIComponent(id)}`, { name }))
export const deleteChannel = async (f: typeof fetch, id: string): Promise<void> => void (await asked(f, 'DELETE', `channels/${encodeURIComponent(id)}`))
export const orderChannels = async (f: typeof fetch, channels: string[]): Promise<void> => void (await asked(f, 'PUT', 'channels/order', { channels }))
export const setChannels = async (f: typeof fetch, of: { kind: FollowKind; ref: string; channels: string[] }): Promise<void> => void (await asked(f, 'PUT', 'channels/links', of))
// Many feeds at once. Core takes 200 ids in a request.
async function inParts(ids: string[], send: (part: string[]) => Promise<Response>): Promise<number> {
	let n = 0
	for (let i = 0; i < ids.length; i += 200) n += Object.values((await (await send(ids.slice(i, i + 200))).json()) as Record<string, number>)[0] ?? 0
	return n
}
// How many moved, or were left.
export const sortFeeds = (f: typeof fetch, channel: string, how: 'add' | 'remove', ids: string[]): Promise<number> =>
	inParts(ids, (part) => asked(f, 'POST', `channels/${encodeURIComponent(channel)}/feeds`, { [how]: part }))
export const unsubscribeAll = (f: typeof fetch, ids: string[]): Promise<number> => inParts(ids, (sourceIds) => asked(f, 'POST', 'subscriptions/remove', { sourceIds }))
// The OPML feed of a channel: an address, or another one; and whether the channel is on the member's profile.
export const newAddress = async (f: typeof fetch, id: string): Promise<void> => void (await asked(f, 'POST', `channels/${encodeURIComponent(id)}/opml`))
export const setPublic = async (f: typeof fetch, id: string, isPublic: boolean): Promise<void> => void (await asked(f, 'PUT', `channels/${encodeURIComponent(id)}/opml`, { isPublic }))
// Some posts, or all of a channel (or 'all') up to what the page had.
export const markRead = async (f: typeof fetch, what: { ids: string[] } | { channel: string; asOf: string }): Promise<void> => void (await asked(f, 'POST', 'read', what))

// Likes, reposts or bookmarks something. id: the member's own post that does. ask: their website, if they have not said yet
// whether it goes there too.
// answer: whether one goes, only with 'rsvp'.
export async function act(f: typeof fetch, does: ActName | 'rsvp', target: Target, copies?: CopiesInput, answer?: Rsvp): Promise<{ id: string; ask: string | null }> {
	const res = await f(`${base()}/acts`, post({ does, ...target, copies, answer }))
	if (!res.ok) throw await refused(res, 'act')
	const { id, ask } = (await res.json()) as { id: string; ask?: string | null }
	return { id, ask: ask ?? null }
}

export async function getNumbers(f: typeof fetch, posts: string[]): Promise<Record<string, Numbers>> {
	// No page waits long for them.
	const res = await f(`${base()}/numbers`, { ...post({ posts }), signal: AbortSignal.timeout(2000) })
	if (!res.ok) throw await refused(res, 'numbers')
	return ((await res.json()) as { numbers: Record<string, Numbers> }).numbers
}

export async function editPost(f: typeof fetch, id: string, content: string, pictures?: PictureRef[], title?: string, event?: EventInfo): Promise<void> {
	const res = await f(`${base()}/posts/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ content, title, pictures, event })
	})
	if (!res.ok) throw await refused(res, 'editPost')
}

export async function cancelEvent(f: typeof fetch, id: string): Promise<void> {
	const res = await f(`${base()}/posts/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
	if (!res.ok) throw await refused(res, 'cancelEvent')
}

// Your own post as the edit form shows it: with names instead of the links to them.
export async function getPostText(f: typeof fetch, id: string): Promise<string> {
	const res = await f(`${base()}/me/posts/${encodeURIComponent(id)}/text`)
	if (!res.ok) throw new Error(await errorMessage(res, `postText ${res.status}`))
	return (await res.json()).content
}

// Who can be mentioned. Nobody for those core refuses: guests, and who is logged out by now.
export async function findPeople(f: typeof fetch, q: string, post: string | null): Promise<NamedPerson[]> {
	const res = await f(`${base()}/me/people?${new URLSearchParams({ q, ...(post && { post }) })}`)
	if (res.status >= 400 && res.status < 500) return []
	if (!res.ok) throw new Error(await errorMessage(res, `people ${res.status}`))
	return (await res.json()).people
}

// forYouNew: up to 100; null for guests, and when core could not count. waitingResponses: from websites and other networks. networks: connected on any device.
export async function getMe(f: typeof fetch): Promise<{ user: TimelineEntry['author']; isAnonymous: boolean; isAdmin?: boolean; isWaiting?: boolean; forYouNew?: number | null; waitingResponses?: number; linkCards?: boolean; pictures?: PictureLimits | null; networks?: Network[] } | null> {
	const res = await f(`${base()}/me`)
	if (res.status === 401) return null
	if (!res.ok) throw new Error(await errorMessage(res, 'getMe failed'))
	return (await res.json()) as { user: TimelineEntry['author']; isAnonymous: boolean; isAdmin?: boolean; isWaiting?: boolean; forYouNew?: number | null; waitingResponses?: number; linkCards?: boolean; pictures?: PictureLimits | null; networks?: Network[] }
}

export async function updateProfile(f: typeof fetch, patch: { handle?: string; displayName?: string }): Promise<void> {
	const res = await f(`${base()}/me`, {
		method: 'PATCH',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(patch)
	})
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, 'updateProfile failed')), { status: res.status })
}

// Answers that connected sites tell of their own posts, hidden here by an admin. Every word is a stranger's.
export interface HiddenFar { name: string; address: string; text: string; post: string | null }
export async function listHiddenFar(f: typeof fetch): Promise<HiddenFar[]> {
	const res = await f(`${base()}/admin/conversations/hidden`)
	if (!res.ok) throw new Error(await errorMessage(res, `hidden answers ${res.status}`))
	return (await res.json()).answers ?? []
}
export async function hideFarAnswer(f: typeof fetch, address: string, hidden: boolean): Promise<void> {
	const res = await f(`${base()}/admin/conversations/hidden`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, hidden }) })
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `hide ${res.status}`)), { status: res.status })
}

// Everything on "For you" up to this arrival has been seen.
export async function markForYouSeen(f: typeof fetch, asOf: string): Promise<void> {
	const res = await f(`${base()}/me/for-you/seen`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ asOf })
	})
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `for-you seen ${res.status}`)), { status: res.status })
}

const NO_SITE = { name: null, description: null, imageUrl: null, icon: null }

// Public instance config (mail capability + tab label/subtitle overrides).
// Fail-soft: any fetch/parse error falls back to defaults, never crashes the layout.
export async function getInstanceConfig(f: typeof fetch): Promise<{
	mailEnabled: boolean
	guestPosting: boolean
	registrationOpen: boolean
	tabLabels: Record<string, string | null>
	tabSubtitles: Record<string, string | null>
	site: { name: string | null; description: string | null; imageUrl: string | null; icon: string | null }
	palette: string | null
	down?: true
}> {
	try {
		const res = await f(`${base()}/instance/config`)
		if (!res.ok) throw new Error(`instance/config ${res.status}`)
		const body = (await res.json()) as { mailEnabled?: boolean; guestPosting?: boolean; registrationOpen?: boolean; tabs?: { labels?: Record<string, string | null>; subtitles?: Record<string, string | null> }; site?: { name: string | null; description: string | null; imageUrl: string | null; icon?: string | null }; palette?: string | null }
		return { mailEnabled: body.mailEnabled === true, guestPosting: body.guestPosting !== false, registrationOpen: body.registrationOpen !== false, tabLabels: body.tabs?.labels ?? {}, tabSubtitles: body.tabs?.subtitles ?? {}, site: { ...NO_SITE, ...body.site }, palette: body.palette ?? null }
	} catch {
		return { mailEnabled: false, guestPosting: true, registrationOpen: true, tabLabels: {}, tabSubtitles: {}, site: NO_SITE, palette: null, down: true }
	}
}

export async function getAdminOverview(f: typeof fetch): Promise<{
	counts: { registeredUsers: number; guests: number; remoteFeeds: number; posts: number }
	federation: { websub: string; rssCloud: boolean; pushIn: boolean; publicUrl: string | null }
	mailEnabled: boolean
	adminEmails: string[]
	scheduler: {
		catalogSize: number
		mostOverdueSeconds: number | null
		attemptedLastWindow: number
		windowSpanSeconds: number | null
	}
}> {
	const res = await f(`${base()}/admin/overview`)
	if (!res.ok) throw new Error(await errorMessage(res, 'getAdminOverview failed'))
	return await res.json()
}

export interface AdminUserRow {
	id: string
	handle: string
	displayName: string
	kind: string
	emailVerified: boolean | null
	createdAt: string
	feedUrl: string | null
	isGuest: boolean
	isWaiting: boolean
	banDomain: string | null
}

export interface PersonDetail {
	person: AdminUserRow
	email: string | null
	postCount: number
	posts: { id: string; content: string; createdAt: string }[]
	held: HeldPost[]
	profile: ReviewProfile
	feedsGone: number
	otherFeeds: { id: string; name: string; followers: number }[]
}

// The author's own DELETE /posts/:id takes no body. Core's admin route
// (DELETE /admin/posts/:id) instead REQUIRES {category, note?} — the same
// removal-audit vocabulary as hide/restore (core/src/api/logical-routes/shared.ts
// readRemovalBody) — and 400s "category invalid" without it. No idempotency
// ledger here (unlike hide/restore's commandId): deletePost's only outcomes are
// the 404/409 guards, nothing to replay against. Answers with the copies on other networks that
// are or may be there still; an admin's delete cannot reach them.
export async function deletePost(
	f: typeof fetch,
	id: string,
	opts: { asAdmin: false } | { asAdmin: true; category: AuditCategory; note?: string } = { asAdmin: false }
): Promise<LeftCopy[]> {
	const path = opts.asAdmin ? `/admin/posts/${encodeURIComponent(id)}` : `/posts/${encodeURIComponent(id)}`
	const init: RequestInit = opts.asAdmin
		? {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ category: opts.category, ...(opts.note ? { note: opts.note } : {}) })
			}
		: { method: 'DELETE' }
	const res = await f(`${base()}${path}`, init)
	if (!res.ok) throw await refused(res, 'deletePost')
	const { left } = ((await res.json().catch(() => null)) ?? {}) as { left?: LeftCopy[] }
	return left ?? []
}

export interface DeviceSession {
	session: { token: string }
	user: { id: string; email: string; name: string; isAnonymous?: boolean }
}

// GET (M3). f already carries cookie + Origin.
export async function listDeviceSessions(f: typeof fetch): Promise<DeviceSession[]> {
	const res = await f(`${base()}/api/auth/multi-session/list-device-sessions`)
	if (!res.ok) throw new Error(await errorMessage(res, `sessions ${res.status}`))
	return (await res.json()) as DeviceSession[]
}

// The active auth user id (better-auth's /get-session); null when signed out.
export async function getActiveAuthUserId(f: typeof fetch): Promise<string | null> {
	const res = await f(`${base()}/api/auth/get-session`)
	if (!res.ok) return null
	const body = (await res.json()) as { user?: { id?: string } } | null
	return body?.user?.id ?? null
}

// POST; caller relays the Set-Cookie the plugin returns.
export async function setActiveSession(f: typeof fetch, sessionToken: string): Promise<Response> {
	const res = await f(`${base()}/api/auth/multi-session/set-active`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ sessionToken })
	})
	if (!res.ok) throw new Error(await errorMessage(res, `set-active ${res.status}`))
	return res
}

export async function revokeSession(f: typeof fetch, sessionToken: string): Promise<Response> {
	const res = await f(`${base()}/api/auth/multi-session/revoke`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ sessionToken })
	})
	if (!res.ok) throw new Error(await errorMessage(res, `revoke ${res.status}`))
	return res
}

// Signed in on this browser. handle: null before the first page an account opens.
export interface HeldAccount { id: string; email: string; handle: string | null; displayName: string; avatar: string | null; active: boolean }
export const getAccounts = async (f: typeof fetch) => (await call<{ accounts: HeldAccount[] }>(f, 'GET', '/me/accounts')).accounts

export interface AdminSettings {
	maxSubsPerUser: number
	maxRemoteItemsPerSource: number
	maxRemoteItemAgeDays: number
	fetchHistoryDays: number
	picturesPerPost: number
	pictureMaxMb: number
	pictureSpaceMb: number
	feedItemLimit: number
	guestPosting: boolean
	registrationOpen: boolean
	approvalRequired: boolean
	linkCards: boolean
	tabLabels: Record<string, string | null>
	tabSubtitles: Record<string, string | null>
	site: { name: string | null; description: string | null; imageUrl: string | null; icon: string | null }
	palette: string | null
}

export async function getAdminSettings(f: typeof fetch): Promise<AdminSettings> {
	const res = await f(`${base()}/admin/settings`)
	if (!res.ok) throw new Error(await errorMessage(res, 'getAdminSettings failed'))
	return (await res.json()) as AdminSettings
}

export async function patchAdminSettings(
	f: typeof fetch,
	body: {
		maxSubsPerUser: number
		maxRemoteItemsPerSource: number
		maxRemoteItemAgeDays: number
		fetchHistoryDays?: number
		picturesPerPost?: number
		pictureMaxMb?: number
		pictureSpaceMb?: number
		feedItemLimit: number
		guestPosting?: boolean
		registrationOpen?: boolean
		approvalRequired?: boolean
		linkCards?: boolean
		tabLabels?: Record<string, string>
		tabSubtitles?: Record<string, string>
		siteName?: string
		siteDescription?: string
		siteImageUrl?: string
	}
): Promise<void> {
	const res = await f(`${base()}/admin/settings`, {
		method: 'PATCH',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	})
	if (!res.ok) throw new Error(await errorMessage(res, 'patchAdminSettings failed'))
}

// --- personal API keys (phase 2 read API) --------------------------------------
// configId: 'user' is required on every call — better-auth's resolveConfiguration()
// falls back to a config literally named 'default' otherwise and throws
// NO_DEFAULT_API_KEY_CONFIGURATION_FOUND (confirmed against the installed
// @better-auth/api-key source and core/test/api-key-plugin.test.ts, Task 1).

export interface ApiKeySummary {
	id: string
	name: string | null
	// The per-key distinguishing fragment ("the starting characters of the
	// API key... for the users to easily identify" — better-auth's own field
	// description). This is what the settings page renders per row.
	start: string | null
	createdAt: string
	permissions: Record<string, string[]> | null
}

export async function listApiKeys(f: typeof fetch, configId: 'user' | 'admin' = 'user'): Promise<ApiKeySummary[]> {
	const res = await f(`${base()}/api/auth/api-key/list?configId=${configId}`)
	if (!res.ok) throw new Error(await errorMessage(res, `listApiKeys ${res.status}`))
	const body = (await res.json()) as { apiKeys: ApiKeySummary[] }
	return body.apiKeys
}

export interface CreatedApiKey {
	key: string // plaintext — the plugin returns this exactly once, on creation
	name: string | null
}

// Core's OWN /me/api-keys route, NOT better-auth's /api/auth/api-key/create —
// that REST endpoint hard-rejects a `permissions` field on any real HTTP
// request (SERVER_ONLY_PROPERTY; verified against the running server, not
// from the plugin's docs). Setting permissions only works via an in-process
// auth.api.createApiKey call, so core exposes this cookie-authed wrapper
// instead, and POST /admin/api-keys for admin-tier keys: the path decides the tier.
// Status is attached to the thrown error (not just folded into the message)
// so the caller can tell a clean 4xx core rejection (bad name, guest
// session) apart from a genuine server error — same distinction
// register/+page.server.ts makes by reading res.status directly, needed
// here too since this helper is the one that owns the fetch.
export async function createApiKey(f: typeof fetch, input: { name: string; permissions: Record<string, string[]> }, configId: 'user' | 'admin' = 'user'): Promise<CreatedApiKey> {
	const res = await f(`${base()}${configId === 'admin' ? '/admin' : '/me'}/api-keys`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: input.name, permissions: input.permissions })
	})
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `createApiKey ${res.status}`)), { status: res.status })
	return (await res.json()) as CreatedApiKey
}

// Body field is `keyId`, not `id` (the plugin's deleteApiKeyBodySchema).
// Status is attached to the thrown error, same as createApiKey above — the
// revoke action (settings/apps/+page.server.ts) needs it to tell a clean
// 4xx core rejection (e.g. an already-revoked/nonexistent key id, a real 404)
// apart from a genuine server error (final review Finding 4).
//
// configId defaults to 'user' (the only caller until phase 4) but MUST be
// passed explicitly as 'admin' for an admin-tier key: the plugin's own
// /api-key/delete handler resolves configId from this body field and 404s
// (KEY_NOT_FOUND) if it doesn't match the key's actual config — confirmed
// against the installed @better-auth/api-key source
// (dist/index.mjs, deleteApiKey: `configIdMatches(apiKey.configId,
// lookupOpts.configId)`). A hardcoded 'user' here would 404 every attempt to
// revoke an admin key, so this is a real parameter, not a decorative one.
export async function revokeApiKey(f: typeof fetch, keyId: string, configId: 'user' | 'admin' = 'user'): Promise<void> {
	const res = await f(`${base()}/api/auth/api-key/delete`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ configId, keyId })
	})
	if (!res.ok) throw Object.assign(new Error(await errorMessage(res, `revokeApiKey ${res.status}`)), { status: res.status })
}

// --- v2 source registry -------------------------------------------------------

export type SubscribeOutcome =
	| { kind: 'source'; created: boolean; sourceId?: string }
	| { kind: 'pending' }
	| { kind: 'local'; handle: string; created: boolean }
	| { kind: 'answer'; answer: FeedAnswer }

// v2 subscribe: no `type` (core derives it), a durable `commandId` instead.
// Replaying an id returns the original result AND its original status, so
// `created` comes from the status line, not the body. `check: false` saves without reading it.
export async function subscribeToSource(f: typeof fetch, input: { url: string; commandId: string; check?: false; channels?: string[] }): Promise<SubscribeOutcome> {
	const res = await f(`${base()}/me/subscriptions`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(input)
	})
	if (res.status === 422) return { kind: 'answer', answer: (await res.json()) as FeedAnswer }
	if (!res.ok) throw new Error(await errorMessage(res, `subscribe ${res.status}`))
	const body = (await res.json()) as { subscription?: unknown; follow?: { handle: string } }
	const created = res.status === 201
	// The pending payload is two keys and nothing else — never the owner
	// projection, so there is no governance to read even if we wanted to.
	if (body.subscription === 'pending') return { kind: 'pending' }
	if (body.follow) return { kind: 'local', handle: body.follow.handle, created }
	return { kind: 'source', created, sourceId: (body.subscription as { sourceId?: string } | undefined)?.sourceId }
}

// By stable source id, never by URL or handle.
export async function unsubscribeSource(f: typeof fetch, sourceId: string, commandId: string): Promise<void> {
	const res = await f(`${base()}/me/subscriptions/${encodeURIComponent(sourceId)}`, {
		method: 'DELETE',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ commandId })
	})
	if (!res.ok) throw new Error(await errorMessage(res, `unsubscribe ${res.status}`))
}

// Null: it works again.
export async function findFeedAgain(f: typeof fetch, sourceId: string): Promise<FeedAnswer | null> {
	const res = await f(`${base()}/me/subscriptions/${encodeURIComponent(sourceId)}/find`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
	if (res.status === 422) return (await res.json()) as FeedAnswer
	if (!res.ok) throw new Error(await errorMessage(res, `find ${res.status}`))
	return null
}

export async function getOwnerFollowing(f: typeof fetch): Promise<OwnerFollowingView> {
	const res = await f(`${base()}/me/following`)
	if (!res.ok) throw new Error(await errorMessage(res, `following ${res.status}`))
	return (await res.json()) as OwnerFollowingView
}

export interface OpmlImportV2 {
	localFollowed: number
	active: number
	pending: number
	unavailable: number
	notSubscribable: number
	capSkipped: number
}
// The command id travels as a header here — the body is XML, not JSON.
export async function importOpmlV2(f: typeof fetch, opml: string, commandId: string): Promise<OpmlImportV2> {
	const res = await f(`${base()}/me/follows/opml`, { method: 'POST', headers: { 'x-rsc-command-id': commandId }, body: opml })
	if (!res.ok) throw new Error(await errorMessage(res, `importOpml ${res.status}`))
	return (await res.json()) as OpmlImportV2
}

// --- approval, review, bans ----------------------------------------------------

export interface HeldPost { id: string; title?: string | null; content: string; inReplyToId: string | null; createdAt: string; page?: HeldPage | null; pictures?: PictureRef[] }
// The web page a waiting post answers. Its pictures are data: URIs.
export interface HeldPage { url: string; card: PageCardInfo | null; authorPhoto: string | null; picture: string | null }
export interface ReviewEntry { id: string; handle: string; displayName: string; email: string | null; isGuest: boolean; banDomain: string | null; createdAt: string; posts: HeldPost[]; profile: ReviewProfile }
// links and picture (a data: URI) as the person gave them; nobody has looked at them yet.
export interface ReviewProfile { bio: string; role: string; pronouns: string; place: string; links: string[]; picture: string | null; updatedAt: string | null }
export interface SeenPerson { id: string; handle: string; displayName: string; postIds: string[]; profileUpdatedAt: string | null }
export interface BanResult { removedSignUps: number; stillActive: string[] }
export interface Ban { kind: 'email' | 'domain'; value: string; createdAt: string }

async function call<T>(f: typeof fetch, method: string, path: string, body?: unknown): Promise<T> {
	const res = await f(`${base()}${path}`, {
		method,
		...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	})
	if (!res.ok) {
		const { field } = ((await res.clone().json().catch(() => null)) ?? {}) as { field?: unknown }
		throw Object.assign(new Error(await errorMessage(res, `${method} ${path} failed (${res.status})`)), { status: res.status, field })
	}
	return (await res.json()) as T
}

// Null: the admin has written none (lib/about.ts).
export const getAbout = async (f: typeof fetch) => (await call<{ text: string | null }>(f, 'GET', '/instance/about')).text
export const saveAbout = (f: typeof fetch, text: string) => call(f, 'PUT', '/admin/about', { text })
export const getHeldPosts = async (f: typeof fetch) => (await call<{ posts: HeldPost[] }>(f, 'GET', '/me/held-posts')).posts
export const deleteHeldPost = (f: typeof fetch, id: string) => call(f, 'DELETE', `/me/held-posts/${encodeURIComponent(id)}`)
export const getReview = (f: typeof fetch, o: { cursor?: string; who?: string; count?: boolean } = {}) => {
	const q = new URLSearchParams()
	if (o.cursor) q.set('cursor', o.cursor)
	if (o.who === 'registered') q.set('who', 'registered')
	if (o.count) q.set('count', '1') // only the total
	return call<{ items: ReviewEntry[]; nextCursor: string | null; total: number }>(f, 'GET', `/admin/review?${q}`)
}
export const approvePerson = (f: typeof fetch, { id, ...seen }: SeenPerson) =>
	call<{ published: number; dropped: number }>(f, 'POST', `/admin/review/${encodeURIComponent(id)}/approve`, seen)
export const listPeople = (f: typeof fetch, o: { q?: string | null; cursor?: string | null }) => {
	const p = new URLSearchParams()
	if (o.q) p.set('q', o.q)
	if (o.cursor) p.set('cursor', o.cursor)
	return call<{ items: AdminUserRow[]; nextCursor: string | null }>(f, 'GET', `/admin/people?${p}`)
}
export const getPersonDetail = (f: typeof fetch, id: string) => call<PersonDetail>(f, 'GET', `/admin/people/${encodeURIComponent(id)}`)
export const deletePerson = (f: typeof fetch, id: string, feeds = false) => call(f, 'DELETE', `/admin/people/${encodeURIComponent(id)}${feeds ? '?feeds=1' : ''}`)
export const removeProfile = (f: typeof fetch, id: string) => call(f, 'DELETE', `/admin/people/${encodeURIComponent(id)}/profile`)
export const banPerson = (f: typeof fetch, id: string, domain: boolean, feeds = false) => call<BanResult>(f, 'POST', `/admin/people/${encodeURIComponent(id)}/ban`, { domain, feeds })
export const deleteWaitingGuests = (f: typeof fetch) => call<{ deleted: number }>(f, 'DELETE', '/admin/review/guests')
export const getBans = async (f: typeof fetch) => (await call<{ bans: Ban[] }>(f, 'GET', '/admin/bans')).bans
export const addBan = (f: typeof fetch, kind: string, value: string) => call<BanResult>(f, 'POST', '/admin/bans', { kind, value })
export const liftBan = (f: typeof fetch, kind: string, value: string) => call(f, 'DELETE', '/admin/bans', { kind, value })

// --- a member's own profile ------------------------------------------------------

export const getOwnProfile = (f: typeof fetch) => call<{ profile: OwnProfile; picture: string | null }>(f, 'GET', '/me/profile')
export const saveOwnProfile = (f: typeof fetch, input: ProfileInput) => call<{ profile: OwnProfile }>(f, 'PUT', '/me/profile', input)
export const importProfile = (f: typeof fetch, url: string) => call<{ draft: ProfileDraft; found: 'card' | 'links' }>(f, 'POST', '/me/profile/import', { url })

// --- replies to pages elsewhere ----------------------------------------------------

// The pictures of a card are data: URIs here; they get an address once a post uses it.
export type LookedUp =
	| { kind: 'post'; id: string }
	| { kind: 'card'; card: PageCardInfo; authorPhoto: string | null; picture: string | null }
	| { kind: 'bare'; url: string; why: string }
	| { kind: 'refused'; why: string }

export const lookUpPage = (f: typeof fetch, url: string) => call<LookedUp>(f, 'POST', '/me/page-cards', { url })

// --- the cards of pages that posts point to ------------------------------------------

export const removeLinkCard = (f: typeof fetch, id: string, asAdmin = false) => call(f, 'DELETE', `${asAdmin ? '/admin/items' : '/posts'}/${encodeURIComponent(id)}/link-card`)
export const setLinkCardsShown = (f: typeof fetch, show: boolean) => call(f, 'PUT', '/me/link-cards', { show })
export const setFeedLinkCards = (f: typeof fetch, sourceId: string, on: boolean) => call(f, 'PUT', `/admin/sources/${encodeURIComponent(sourceId)}/link-cards`, { on })

// --- responses from other sites: the same calls for a member and for the admin ---------
// Core takes the member from the session; no request here names one.

export type ResponsesBase = '/me/webmentions' | '/admin/webmentions'
export interface MemberResponseSettings { mode: Mode; siteOn: boolean; rules: SenderRule[]; waiting: number }
export interface AdminResponseSettings {
	on: boolean
	defaultMode: Mode
	rules: SenderRule[]
	audit: { actorHandle: string | null; action: string; about: string; createdAt: string }[]
	failures: { postId: string; target: string; error: string }[]
}

export const listResponses = (f: typeof fetch, b: ResponsesBase, at: Place, limit?: number) => call<{ items: ModeratedResponse[]; nextCursor: string | null }>(f, 'GET', `${b}?${place(at)}${limit ? `&limit=${limit}` : ''}`)
export const actOnResponse = (f: typeof fetch, b: ResponsesBase, id: string, action: string, changedAt: string) =>
	call(f, 'POST', `${b}/${encodeURIComponent(id)}`, { action, changedAt })
export const addSenderRule = (f: typeof fetch, b: ResponsesBase, action: string, site: string) => call(f, 'POST', `${b}/rules`, { action, site })
export const removeSenderRule = (f: typeof fetch, b: ResponsesBase, id: string) => call(f, 'DELETE', `${b}/rules/${encodeURIComponent(id)}`)
export const getResponseSettings = (f: typeof fetch) => call<MemberResponseSettings>(f, 'GET', '/me/webmentions/settings')
export const getAdminResponseSettings = (f: typeof fetch) => call<AdminResponseSettings>(f, 'GET', '/admin/webmentions/settings')
export const saveResponseSettings = (f: typeof fetch, b: ResponsesBase, body: { mode: string } | { on: boolean; defaultMode: string }) =>
	call(f, 'PUT', `${b}/settings`, body)

// --- apps that post for a member -------------------------------------------------------

export const getApps = async (f: typeof fetch) => (await call<{ apps: AllowedApp[] }>(f, 'GET', '/me/apps')).apps
export const removeApp = (f: typeof fetch, id: string) => call(f, 'DELETE', `/me/apps/${encodeURIComponent(id)}`)
// Refused is an answer here: it says why, and where the app may hear of it.
async function appCall<T>(f: typeof fetch, path: string, body: unknown): Promise<T | { error: string; back?: string }> {
	const res = await f(`${base()}/me/apps/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	return (await res.json()) as T | { error: string; back?: string }
}
export const askForApp = (f: typeof fetch, asked: Record<string, string>) => appCall<Exclude<AppAsks, { error: string }>>(f, 'ask', asked)
export const allowApp = (f: typeof fetch, body: { asked: Record<string, string>; rights: string[]; networks: boolean; login?: true }) => appCall<{ url: string }>(f, 'allow', body)

// --- copies on other networks ----------------------------------------------------------
// Each needs what lib/server/unlock.ts adds, but for the first step of connecting.

export const getConnections = (f: typeof fetch) => call<Connections>(f, 'GET', '/me/networks')
export const startConnecting = (f: typeof fetch, network: Network, who: { server: string } | { handle: string } | { website: string }) => call<{ url: string; state: string }>(f, 'POST', `/me/networks/${network}/start`, who)
export const finishConnecting = (f: typeof fetch, network: Network, body: Record<string, unknown>) => call(f, 'POST', `/me/networks/${network}/finish`, body)
export const disconnectNetwork = (f: typeof fetch, network: Network) => call(f, 'DELETE', `/me/networks/${network}`)
// Whether likes, reposts and bookmarks go to the own website too. post: the one that was asked about.
export const chooseActs = (f: typeof fetch, on: boolean, post?: string) => call(f, 'PUT', '/me/networks/acts', { on, post })
// A code that lets another device of the same member share the connections of this one.
export const newDeviceCode = (f: typeof fetch) => call<{ code: string; until: string }>(f, 'POST', '/me/networks/devices/code')
export const addDevice = (f: typeof fetch, code: string) => call(f, 'POST', '/me/networks/devices', { code })
export const removeDevice = (f: typeof fetch, id: string) => call(f, 'DELETE', `/me/networks/devices/${encodeURIComponent(id)}`)
export const getOwnCopies = async (f: typeof fetch, postId: string) => (await call<{ copies: OwnCopy[] }>(f, 'GET', `/me/posts/${encodeURIComponent(postId)}/copies`)).copies
export const doWithCopy = (f: typeof fetch, postId: string, network: Network, what: string) => call(f, 'POST', `/me/copies/${encodeURIComponent(postId)}/${network}`, { do: what })

// What came back to them. `admin`: for all members.
const answersBase = (admin: boolean) => (admin ? '/admin/networks' : '/me/networks')
export const getMyAnswers = (f: typeof fetch) => call<MemberAnswers>(f, 'GET', '/me/networks/answers')
export const getAllAnswers = (f: typeof fetch, before: string | null) => call<{ answers: ListedForAdmin[]; nextCursor: string | null; blocked: BlockedThere[] }>(f, 'GET', `/admin/networks${before ? `?before=${encodeURIComponent(before)}` : ''}`)
export const actOnAnswer = (f: typeof fetch, admin: boolean, key: string, what: string) => call(f, 'POST', `${answersBase(admin)}/answers/${encodeURIComponent(key)}`, { do: what })
export const setAnswersMode = (f: typeof fetch, mode: AnswersMode) => call(f, 'PUT', '/me/networks/mode', { mode })
export const liftAnswerBlock = (f: typeof fetch, admin: boolean, id: string) => call(f, 'DELETE', `${answersBase(admin)}/blocks/${encodeURIComponent(id)}`)
