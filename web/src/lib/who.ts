import { getContext, setContext } from 'svelte'
import { page } from '$app/state'
import type { LayoutData } from '../routes/$types'

// Who writes here, for every place to write: while core does not answer it is who it was before (routes/+layout.svelte).
// unknown: nothing was known before, and that is not a visitor. Not a module's state: the server has many at once.
export type Who = Pick<LayoutData, 'me' | 'mustLogInToPost' | 'copies'> & { unknown?: boolean }
const KEY = 'rsc:who'
export const setWho = (who: () => Who) => setContext(KEY, who)
// fallback: where there is no layout, as in tests.
export const getWho = (fallback: () => Who = () => (page.data ?? {}) as Who): (() => Who) => getContext(KEY) ?? fallback
