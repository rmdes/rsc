import type { Actions, PageServerLoad } from './$types'
import { error, fail, redirect } from '@sveltejs/kit'
import { addDevice, chooseActs, disconnectNetwork, getMyAnswers, newDeviceCode, removeDevice, startConnecting } from '#lib/api.ts'
import { NETWORK_NAMES, accountName, connectProblem, isNetwork } from '#lib/networks.ts'
import { PAGE, STATE, actOnCopy, connections, liftBlock, onAnswer, saveMode, statePath } from '#lib/server/networks.ts'
import { qr } from '#lib/server/qr.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { ensureUnlock, withUnlock } from '#lib/server/unlock.ts'

export const load: PageServerLoad = async (event) => {
	const { me } = await event.parent()
	if (!hasSession(event.cookies) || !me) redirect(303, '/login')
	if (me.isAnonymous) return { who: 'guest' as const }
	if (me.isWaiting) return { who: 'waiting' as const }
	const [found, answers] = await Promise.all([connections(event), getMyAnswers(fetcher(event))]).catch(() => error(503, "Can't load this page right now — try again shortly."))
	// Anybody can write an address, so it only says what is so.
	const asked = (name: string) => {
		const network = event.url.searchParams.get(name)
		return isNetwork(network) ? { network, now: found.networks.find((n) => n.network === network) } : null
	}
	const connected = asked('connected'), gone = asked('disconnected'), failed = asked('network'), problem = event.url.searchParams.get('problem')
	return {
		who: 'member' as const,
		...found,
		devices: found.devices ?? [],
		// Null for a member who has nothing to do with this.
		answers: answers.mode !== 'show' || answers.waiting.length || answers.shown.length || answers.removed.length || answers.blocked.length || found.networks.some((n) => n.here || n.elsewhere) ? answers : null,
		done: event.url.searchParams.has('added') && found.networks.some((n) => n.here) ? 'This device is added.'
			: connected?.now?.here ? `Connected to ${NETWORK_NAMES[connected.network]} as ${accountName(connected.now.here.address, connected.network)}.`
			: gone?.now && !gone.now.here && !gone.now.elsewhere ? `Disconnected from ${NETWORK_NAMES[gone.network]}.`
			: null,
		problem: failed && problem ? { network: failed.network, text: connectProblem(failed.network, problem) } : null
	}
}

function deviceFailed(err: unknown, deviceError: string) {
	const { status = 503 } = err as { status?: number }
	if (status === 401) redirect(303, '/login')
	return fail(status, { deviceError })
}

export const actions = {
	connect: async (event) => {
		const form = await event.request.formData()
		const network = form.get('network'), typed = String(form.get('address') ?? '').trim()
		if (!isNetwork(network)) return fail(400, { problem: null })
		let started: { url: string; state: string }
		try {
			// People also give their whole name there: @ann@garden.social.
			started = await startConnecting(fetcher(event), network, network === 'site' ? { website: typed } : network === 'mastodon' ? { server: typed.replace(/^@?[^@/]+@/, '') } : { handle: typed })
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			if (status === 401) redirect(303, '/login')
			if (status === 403) redirect(303, PAGE)
			return fail(status ?? 503, { network, typed, problem: connectProblem(network, message) })
		}
		ensureUnlock(event.cookies)
		event.cookies.set(STATE, started.state, { path: statePath(network), httpOnly: true, sameSite: 'lax', maxAge: 600 })
		redirect(303, started.url, { external: true }) // the login of the member's network; core allows only https
	},
	disconnect: async (event) => {
		const network = (await event.request.formData()).get('network')
		if (!isNetwork(network)) return fail(400, { problem: null })
		try {
			await disconnectNetwork(withUnlock(event, fetcher(event)), network)
		} catch (err) {
			const { status } = err as { status?: number }
			if (status === 401) redirect(303, '/login')
			return fail(status ?? 503, { network, problem: connectProblem(network, 'failed') })
		}
		redirect(303, `${PAGE}?disconnected=${network}`)
	},
	// On a device that is connected: shows the code. The link carries it behind the #, which no server sees.
	code: async (event) => {
		try {
			const { code } = await newDeviceCode(withUnlock(event, fetcher(event)))
			const link = `${event.url.origin}${PAGE}#add=${code}`
			return { code, link, qr: qr(link) }
		} catch (err) {
			return deviceFailed(err, 'That did not work. Try again later.')
		}
	},
	// On the new one.
	add: async (event) => {
		const code = String((await event.request.formData()).get('code') ?? '').trim()
		ensureUnlock(event.cookies)
		try {
			await addDevice(withUnlock(event, fetcher(event)), code)
		} catch (err) {
			return deviceFailed(err, 'RSC does not know that code. It works once, for ten minutes, and only for your own account. Get a new one if you need it.')
		}
		redirect(303, `${PAGE}?added`)
	},
	remove: async (event) => {
		try {
			await removeDevice(withUnlock(event, fetcher(event)), String((await event.request.formData()).get('id') ?? ''))
		} catch (err) {
			return deviceFailed(err, 'That did not work. Try again later.')
		}
		return { removed: true as const }
	},
	acts: async (event) => {
		try {
			await chooseActs(fetcher(event), (await event.request.formData()).has('on'))
		} catch (err) {
			return deviceFailed(err, 'That did not work. Try again later.')
		}
		return { acts: true as const }
	},
	copy: actOnCopy,
	answer: onAnswer,
	mode: saveMode,
	lift: liftBlock(false)
} satisfies Actions
