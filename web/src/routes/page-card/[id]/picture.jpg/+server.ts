import type { RequestHandler } from './$types'
import { passCard } from '#lib/server/card.ts'

export const GET: RequestHandler = ({ params, fetch }) => passCard(fetch, `/page-cards/${encodeURIComponent(params.id)}/picture.jpg`)
