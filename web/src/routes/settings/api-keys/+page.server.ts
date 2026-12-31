import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

// Its name before there were apps.
export const load: PageServerLoad = () => redirect(308, '/settings/apps')
