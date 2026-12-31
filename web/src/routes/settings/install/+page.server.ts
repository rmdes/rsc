import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ parent }) => {
	const { me } = await parent()
	if (!me || me.isAnonymous) redirect(303, me ? '/settings' : '/login')
}
