import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { doWithCopy, finishConnecting, getConnections, getOwnCopies, type CopiesInput } from '#lib/api.ts'
import { NETWORK_NAMES, copyRefused, isNetwork, type CopyChoice, type LeftCopy, type Network, type OwnCopy } from '#lib/networks.ts'
import { fetcher } from './session.ts'
import { unlockOf, withUnlock } from './unlock.ts'

type Event = Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>

export const PAGE = '/settings/networks'
// The mark of a login that is on its way, one for each network: only the browser that began may finish.
export const STATE = 'rsc.connect'
export const statePath = (network: Network): string => `/connect/${network}`

export const connections = (event: Event) => getConnections(withUnlock(event, fetcher(event)))

// For the boxes below an editor. Core is asked only where something can be connected.
export async function copyChoice(event: Event): Promise<Omit<CopyChoice, 'member'> | undefined> {
	if (!unlockOf(event.cookies)) return undefined
	const found = await connections(event).catch(() => null)
	const networks = found?.networks.flatMap(({ network, here }) => (here ? [{ network, ticked: here.ticked }] : [])) ?? []
	return networks.length ? { form: crypto.randomUUID(), networks } : undefined
}

// What CopyTicks.svelte sends. Undefined: a form without the boxes.
export function readCopies(form: FormData): CopiesInput | undefined {
	const id = form.get('copies')
	return id === null ? undefined : { to: form.getAll('copy').map(String), form: String(id), member: String(form.get('copiesFor') ?? '') }
}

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
