import type { SubmitFunction } from '$app/forms'
import { invalidateAll } from '$app/navigation'

/** use:enhance guard — confirm() before submit, then apply the result. No-JS falls through to a plain POST. */
export function confirmSubmit(message: string): SubmitFunction {
	return ({ cancel }) => {
		if (typeof confirm === 'function' && !confirm(message)) cancel()
		return async ({ update }) => update()
	}
}

/** use:enhance for lists that can be out of date: a refusal also loads the page anew, which enhance does only after a success. */
export const reloadAfter: SubmitFunction = () => async ({ result, update }) => {
	if (result.type === 'failure') await invalidateAll()
	await update()
}
