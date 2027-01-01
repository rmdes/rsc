import type { Handle, HandleFetch } from '@sveltejs/kit/hooks'
import { error, json } from '@sveltejs/kit'
import { refusal } from '#lib/acts.ts'
import { getMe } from '#lib/api.ts'
import { LOOK_COOKIE, readLook } from '#lib/look.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'

// One gate for the whole admin surface, mirroring core's own reasoning for
// its app.use('/admin/*', authed, requireAdmin()) wildcard (core/src/api/
// app.ts): a route can't ship ungated by forgetting to add a check, because
// there is nothing per-route to forget. Scoped to non-GET/HEAD only —
// GET navigation under /admin/* is already covered by admin/
// +layout.server.ts's own isAdmin check with no redundant round-trip;
// this hook exists specifically because SvelteKit runs form actions
// BEFORE any layout load(), so that check alone does not cover actions.
// Not currently exploitable either way (core's own /admin/* session gate
// is the real, load-bearing boundary and already holds) — this is
// defense-in-depth against a future refactor silently relying on the
// SvelteKit-layer check alone.
export const handle: Handle = async ({ event, resolve }) => {
	const isAdminPath = event.url.pathname === '/admin' || event.url.pathname.startsWith('/admin/')
	const isMutating = event.request.method !== 'GET' && event.request.method !== 'HEAD'
	if (isAdminPath && isMutating) {
		const me = await getMe(fetcher(event))
		if (!me?.isAdmin) throw error(404, 'Not found')
	}
	// Only the forms of people with a session may be large (pictures, an OPML file). The server's own
	// limit is for all: BODY_SIZE_LIMIT.
	const large = Number(event.request.headers.get('content-length') ?? 0) > 1024 * 1024
	if (large && !(event.request.headers.get('content-type')?.startsWith('multipart/form-data') && hasSession(event.cookies))) {
		// A draft with pictures waits for the login (routes/drafts).
		if (event.url.pathname === '/drafts' && !hasSession(event.cookies)) return json({ code: 'login', error: refusal(401) }, { status: 401 })
		return new Response('Too large', { status: 413 })
	}
	// Node reads a form of very many fields for seconds. A real one has few, however long its text.
	const { headers } = event.request
	if (headers.get('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded') && !(Number(headers.get('content-length') ?? NaN) <= 64 * 1024)) {
		if ((await event.request.clone().text()).split('&', 1001).length > 1000) return new Response('Too many fields', { status: 413 })
	}
	const response = await resolve(event, {
		// After the layout's load, which knows the site's own colours. An error page may come without it.
		transformPageChunk: ({ html }) => {
			const { mode, palette } = event.locals.look ?? readLook(event.cookies.get(LOOK_COOKIE))
			return html.replace('%rsc.look%', `data-palette="${palette}"${mode === 'auto' ? '' : ` data-theme="${mode}"`}`)
		}
	})
	// The service worker keeps pages for one member (service-worker/keeper.ts).
	if (event.locals.viewer && response.headers.get('content-type')?.startsWith('text/html')) {
		response.headers.set('x-rsc-page', event.locals.down ? 'down' : event.locals.viewer)
		// Or Back would show a page of somebody who has logged out, from the browser's own store, and the worker would keep it again.
		if (event.locals.viewer !== '-') response.headers.set('cache-control', 'private, no-store')
	}
	// A deleted post whose conversation is still shown: load cannot set a status without
	// giving up the page. In-app navigation keeps its 200, or it would show an error page.
	if (event.locals.gone && !event.isDataRequest && response.status === 200) {
		return new Response(response.body, { status: 410, headers: response.headers })
	}
	return response
}

// SvelteKit gives a request the browser's cookies where core has this site's host name, or a name
// under it. Core gets only what session.ts puts in the header: rsc.unlock is not for every call.
export const handleFetch: HandleFetch = ({ request, fetch }) => fetch(new Request(request, { credentials: 'omit' }))
