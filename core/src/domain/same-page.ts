// Apart from hcard.ts, whose parser must not load in the main thread.

// One page under its usual spellings: http or https, www., a trailing slash.
export function pageKey(v: string): string | null {
  if (!URL.canParse(v)) return null
  const u = new URL(v)
  let end = u.pathname.length
  while (u.pathname[end - 1] === '/') end-- // not /\/+$/, whose time grows with the square of the slashes
  return `${u.host.replace(/^www\./, '')}${u.pathname.slice(0, end)}${u.search}`
}
export function samePage(a: string, b: string): boolean {
  const k = pageKey(a)
  return k !== null && k === pageKey(b)
}
