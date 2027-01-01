import { isSilent, PATIENT, within, withMark } from './rules.ts'

const LONG = 10_000
// What the browser gets for a page. An answer of the server never waits for the store: that is looked at only if there is none.
export async function answer({ asked, kept, away, online }: { asked: Promise<Response>; kept: () => Promise<Response | undefined>; away: () => Promise<Response>; online: () => boolean }): Promise<Response> {
	const copy = (why: 'offline' | 'server', ms?: number) => within(kept().then(async (res) =>
		res && new Response(withMark(await res.text(), res.headers.get('x-rsc-at')!, why), { headers: { 'content-type': 'text/html; charset=utf-8' } })), ms)
	try {
		const res = await within(asked, LONG, true)
		return res && !isSilent(res) ? res : ((await copy('server')) ?? res ?? (await asked))
	} catch {
		return (await copy(online() ? 'server' : 'offline', PATIENT)) ?? away()
	}
}
