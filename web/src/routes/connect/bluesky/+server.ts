import type { RequestHandler } from './$types'
import { comeBack } from '#lib/server/networks.ts'

// The state in the address is Bluesky's own. Core holds this browser's against the login it belongs to.
export const GET: RequestHandler = (event) => comeBack(event, 'bluesky', (state) => ({ params: event.url.search.slice(1), state }))
