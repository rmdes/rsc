// While core does not say who is logged in (`meUnknown` of routes/+layout.server.ts), what was known before stays.
// undefined: nothing was.
export function lastKnown<T>(): (unknown: boolean | undefined, now: T) => T | undefined {
	let last: T | undefined
	return (unknown, now) => (unknown ? last : (last = now))
}
