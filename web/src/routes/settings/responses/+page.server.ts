import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

// Its name before "Interactions", now "Moderation".
export const load: PageServerLoad = ({ url }) => redirect(308, `/settings/moderation${url.search}`)
