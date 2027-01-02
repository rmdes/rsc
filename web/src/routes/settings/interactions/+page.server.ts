import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

// Its name before "Moderation". Not for good yet: browsers keep that, and an older version of RSC has its page here.
export const load: PageServerLoad = ({ url }) => redirect(307, `/settings/moderation${url.search}`)
