import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

// Its name before "Interactions".
export const load: PageServerLoad = ({ url }) => redirect(308, `/settings/interactions${url.search}`)
