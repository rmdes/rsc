export const COOKIE_AGE = 400 * 24 * 3600 // the longest that browsers keep one

export function remember(name: string, value: string): void {
	document.cookie = `${name}=${value}; path=/; max-age=${COOKIE_AGE}; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`
}
export const recall = (name: string): string | undefined => document.cookie.split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1)
