import type { SubmitFunction } from '$app/forms'
import { invalidateAll } from '$app/navigation'

/** use:enhance guard — confirm() before submit, then apply the result. No-JS falls through to a plain POST. */
export function confirmSubmit(message: string | (() => string), after: SubmitFunction = () => async ({ update }) => update()): SubmitFunction {
	return (input) => {
		if (typeof confirm === 'function' && !confirm(typeof message === 'string' ? message : message())) input.cancel()
		return after(input)
	}
}

/** use:enhance for lists that can be out of date: a refusal because something changed or is gone also loads the page anew. Any other keeps the page: core may be away. */
export const reloadAfter: SubmitFunction = () => async ({ result, update }) => {
	if (result.type === 'failure' && (result.status === 404 || result.status === 409)) await invalidateAll()
	await update()
}
