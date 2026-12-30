import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

// Its place before Settings had tabs.
export const load: PageServerLoad = ({ url }) => redirect(308, `/settings/interactions${url.search}`)
