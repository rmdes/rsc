import { randomBytes } from 'node:crypto'
import type { Cookies } from '@sveltejs/kit'
import { deviceName } from '../device-name.ts'

// What opens the member's accounts on other networks, and only this browser has it (spec
// 2026-12-30-other-networks §2). Core gets it in a header of its own, on the calls that need it.
// Never in a log, never in the data of a page.
export const UNLOCK = 'rsc.unlock'

const keep = (cookies: Cookies, value: string): void => cookies.set(UNLOCK, value, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 400 * 86400 })

export function unlockOf(cookies: Cookies): string | null {
	const value = cookies.getAll().find((c) => c.name === UNLOCK)?.value ?? ''
	return /^[\w-]{43}$/.test(value) ? value : null
}

// When somebody begins to connect.
export const ensureUnlock = (cookies: Cookies): void => keep(cookies, unlockOf(cookies) ?? randomBytes(32).toString('base64url'))

// Core also learns the kind of device, for the member's list of them (settings/networks).
// Only for connections, for posting, changing and deleting, and for the copies of an own post.
export function withUnlock({ cookies, request }: { cookies: Cookies; request?: Request }, f: typeof fetch): typeof fetch {
	const value = unlockOf(cookies)
	if (!value) return f
	keep(cookies, value) // its 400 days begin again
	return (input, init = {}) => {
		const headers = new Headers(init?.headers)
		headers.set('x-rsc-unlock', value)
		headers.set('x-rsc-device', deviceName(request?.headers.get('user-agent')))
		return f(input, { ...init, headers })
	}
}
