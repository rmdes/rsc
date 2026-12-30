import type { RequestHandler } from './$types'
import { passCard } from '#lib/server/card.ts'

// A picture of a post. Core has it, and is not reachable from outside.
export const GET: RequestHandler = ({ params, fetch }) => passCard(fetch, `/pictures/${encodeURIComponent(params.id)}`)
