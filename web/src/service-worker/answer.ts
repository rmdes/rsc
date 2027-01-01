import { isSilent, PATIENT, within, withMark } from './rules.ts'

const LONG = 10_000
// What the browser gets for a page. An answer of the server never waits for the store: that is looked at only if there is none.
export async function answer({ asked, kept, away, online }: { asked: Promise<Response>; kept: () => Promise<Response | undefined>; away: () => Promise<Response>; online: () => boolean }): Promise<Response> {
	const copy = (why: 'offline' | 'server', ms?: number) => within(kept().then(async (res) =>
		res && new Response(withMark(await res.text(), res.headers.get('x-rsc-at')!, why), { headers: { 'content-type': 'text/html; charset=utf-8' } })), ms)
	try {
		const res = await within(asked, LONG, true)
		if (res && !isSilent(res)) return res
		const old = await copy('server')
		if (old) return old
		const late = res ?? (await asked)
		// RSC marks its own pages. An error without the mark is of a server in between, while RSC is updated: no answer.
		if (!isSilent(late) || late.headers.has('x-rsc-page')) return late
		const offline = await away()
		return offline.type === 'error' ? late : offline
	} catch {
		return (await copy(online() ? 'server' : 'offline', PATIENT)) ?? away()
	}
}
