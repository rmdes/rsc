import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { actOnAnswer, doWithCopy, finishConnecting, getConnections, getOwnCopies, liftAnswerBlock, setAnswersMode, type CopiesInput } from '#lib/api.ts'
import { NETWORK_NAMES, answerRefused, copyRefused, isNetwork, type AnswersMode, type CopyChoice, type LeftCopy, type Network, type OwnCopy, type ThereSaid } from '#lib/networks.ts'
import { fetcher } from './session.ts'
import { unlockOf, withUnlock } from './unlock.ts'

type Event = Pick<RequestEvent, 'fetch' | 'url' | 'cookies'> & { request?: Request }

export const PAGE = '/settings/networks'
const MODERATION = '/settings/moderation'
// The mark of a login that is on its way, one for each network: only the browser that began may finish.
export const STATE = 'rsc.connect'
export const statePath = (network: Network): string => `/connect/${network}`

export const connections = (event: Event) => getConnections(withUnlock(event, fetcher(event)))

// For the boxes below an editor. Core is asked only where something can be connected.
export async function copyChoice(event: Event): Promise<Omit<CopyChoice, 'member'> | undefined> {
	if (!unlockOf(event.cookies)) return undefined
	const found = await connections(event).catch(() => null)
	const networks = found?.networks.flatMap(({ network, here }) => (here ? [{ network, ticked: here.ticked, address: here.address }] : [])) ?? []
	return networks.length ? { form: crypto.randomUUID(), networks, acts: found?.acts ?? null } : undefined
}

// What CopyTicks.svelte sends. Undefined: a form without the boxes.
export function readCopies(form: FormData): CopiesInput | undefined {
	const id = form.get('copies')
	return id === null ? undefined : { to: form.getAll('copy').map(String), form: String(id), member: String(form.get('copiesFor') ?? '') }
}

// After posting: which ticked networks got no copy goes along in the address (MissedCopies.svelte).
export const tellMissed = (to: string, missed: Network[]): string => missed.reduce((at, n) => `${at}${at.includes('?') ? '&' : '?'}missed=${n}`, to)
// Anybody can write an address, so only the two names come out of it.
export const missedOf = (url: URL): Network[] => Object.keys(NETWORK_NAMES).filter(isNetwork).filter((n) => url.searchParams.getAll('missed').includes(n))

// For the author of a post. Never a reason not to show the page.
export const ownCopies = (event: Event, postId: string): Promise<OwnCopy[]> => getOwnCopies(withUnlock(event, fetcher(event)), postId).catch(() => [])

// What is left on other networks of an own post that was deleted.
export async function leftOf(event: Event, postId: string): Promise<LeftCopy[]> {
	const found = await connections(event).catch(() => null)
	return found?.open.filter((c) => c.postId === postId && c.postGone).map(({ network, url, state }) => ({ network, url, state })) ?? []
}

// The way back from a network's login. The address holds a code, so nothing of it goes on: not
// into the next address, and no error is thrown that could be logged.
export async function comeBack(event: RequestEvent, network: Network, body: (state: string) => Record<string, unknown> | null): Promise<never> {
	const state = event.cookies.get(STATE)
	event.cookies.delete(STATE, { path: statePath(network) })
	const ask = state ? body(state) : null
	let problem = 'expired', status: number | undefined
	if (ask) {
		try {
			await finishConnecting(withUnlock(event, fetcher(event)), network, ask)
			problem = ''
		} catch (err) {
			status = (err as { status?: number }).status
			problem = status === 400 ? (err as Error).message : 'failed'
		}
	}
	if (status === 401) redirect(303, '/login')
	if (status === 403) redirect(303, PAGE) // says why this is not there for them
	redirect(303, problem ? `${PAGE}?${new URLSearchParams({ network, problem })}` : `${PAGE}?connected=${network}`)
}

const DONE: Record<string, (name: string) => string> = {
	again: (name) => `RSC is posting to ${name} again. If that fails, you see it here.`,
	delete: (name) => `Deleted on ${name}.`,
	forget: () => 'Taken off the list.'
}

// The answer to CopyTrouble.svelte, in the settings and below a post.
export async function actOnCopy(event: RequestEvent) {
	const form = await event.request.formData()
	const network = form.get('network'), what = String(form.get('do') ?? '')
	if (!isNetwork(network) || !Object.hasOwn(DONE, what)) return fail(400, { error: 'Nothing was done. Press one of the buttons.' })
	try {
		await doWithCopy(withUnlock(event, fetcher(event)), String(form.get('id') ?? ''), network, what)
	} catch (err) {
		const { status, message } = err as Error & { status?: number }
		if (status === 401) redirect(303, '/login')
		return fail(status ?? 503, { error: copyRefused(network, message, status) })
	}
	return { copy: DONE[what](NETWORK_NAMES[network]) }
}

const which = (who: string, there: string) => (there ? `: the interaction from ${who} on ${there}` : '')
// For the member, as of an interaction from a website (response-actions.ts), and where it can be undone.
const ANSWER_DONE: Record<string, (who: string, there: string) => string> = {
	show: (who, there) => `Shown${which(who, there)}.`,
	remove: (who, there) => `Hidden${which(who, there)}.`,
	block: (who, there) => (there ? `Blocked ${who}. Their interactions are hidden.` : 'Blocked.')
}
const UNDO: Record<string, string> = { remove: ' Under Settings, Moderation it can be shown again.', block: ' Under Settings, Moderation the block can be lifted.' }
const ADMIN_DONE: Record<string, string> = {
	show: 'Shown below the post.',
	remove: 'Removed. Under Other networks it can be shown again.',
	block: 'Blocked. Under Other networks the block can be lifted.'
}
const nothing = (at: ThereSaid['at'] = 'list') => fail(400, { there: { at, error: 'Nothing was done. Press one of the buttons.' } as ThereSaid })

async function say(work: Promise<unknown>, done: string, at: ThereSaid['at'] = 'list') {
	try {
		await work
	} catch (err) {
		const { status, message } = err as Error & { status?: number }
		if (status === 401) redirect(303, '/login')
		return fail(status ?? 503, { there: { at, error: answerRefused(message) } as ThereSaid })
	}
	return { there: { at, done } as ThereSaid }
}

// The answer to AnswerActions.svelte: below a post, in the settings and in the admin's list. `as`
// only picks the address in core, which checks both itself.
export async function onAnswer(event: RequestEvent) {
	const form = await event.request.formData()
	const what = String(form.get('do') ?? '')
	if (!Object.hasOwn(ANSWER_DONE, what)) return nothing()
	const admin = form.get('as') === 'admin', who = String(form.get('name') ?? ''), network = form.get('network')
	const done = admin ? ADMIN_DONE[what] : ANSWER_DONE[what](who, who && isNetwork(network) ? NETWORK_NAMES[network] : '') + (event.url.pathname === MODERATION ? '' : (UNDO[what] ?? ''))
	return say(actOnAnswer(fetcher(event), admin, String(form.get('key') ?? ''), what), done)
}
export const liftBlock = (admin: boolean) => async (event: RequestEvent) =>
	say(liftAnswerBlock(fetcher(event), admin, String((await event.request.formData()).get('id') ?? '')), admin ? 'Lifted. What was removed stays removed until it is shown again.' : 'Lifted. What was hidden stays hidden until you show it again.', admin ? 'list' : 'rules')
export async function saveMode(event: RequestEvent) {
	const mode = String((await event.request.formData()).get('mode') ?? '')
	return ['show', 'hold', 'off'].includes(mode) ? say(setAnswersMode(fetcher(event), mode as AnswersMode), 'Saved.', 'mode') : nothing('mode')
}
