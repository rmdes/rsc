import { loadSources, sourceActions } from '$lib/server/admin-sources'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = (event) => loadSources(event, 'instances')
export const actions: Actions = sourceActions('instances')
