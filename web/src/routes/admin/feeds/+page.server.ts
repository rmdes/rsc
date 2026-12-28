import { loadSources, sourceActions } from '$lib/server/admin-sources'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = (event) => loadSources(event, 'feeds')
export const actions: Actions = sourceActions('feeds')
