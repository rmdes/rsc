// Why a feed could not be read. Core stores and sends the code; web writes the sentence.
export const FETCH_REASONS = ['cloudflare', 'refused', 'not_found', 'not_a_feed', 'too_large', 'redirects', 'too_many', 'site_error', 'timeout', 'no_answer', 'unavailable'] as const
export type FetchReason = (typeof FETCH_REASONS)[number]
export const isFetchReason = (v: unknown): v is FetchReason => (FETCH_REASONS as readonly unknown[]).includes(v)

// These may pass by themselves, so a member can subscribe all the same.
export const MAY_PASS: ReadonlySet<FetchReason> = new Set<FetchReason>(['too_many', 'site_error', 'timeout', 'no_answer'])

// `server: cloudflare` alone says nothing: most sites behind Cloudflare can be read.
const CLOUDFLARE_BLOCK = /Attention Required! \| Cloudflare|error code: 10\d\d|cf-error-details/

// Null: nothing in the status or headers explains it. Ask only when the body is no feed:
// some feeds work with an odd status.
export function reasonFor(res: { status: number; headers: Headers }, body: string): FetchReason | null {
  const { status, headers } = res
  if (headers.has('cf-mitigated')) return 'cloudflare'
  if (status < 400) return null
  if (status === 403 && /cloudflare/i.test(headers.get('server') ?? '') && CLOUDFLARE_BLOCK.test(body.slice(0, 20_000))) return 'cloudflare'
  if (status === 404 || status === 410) return 'not_found'
  if (status === 401 || status === 403 || status === 451) return 'refused'
  if (status === 429) return 'too_many'
  return 'site_error'
}

// What fetchBounded says when no answer came. `blocked …` is the guard for private
// addresses, unknown names and removed feeds: one reason for all, so nobody can tell which.
export function reasonForFailure(diagnostic: string): FetchReason {
  if (diagnostic.startsWith('blocked ')) return 'unavailable'
  return diagnostic === 'too many redirects' ? 'redirects' : 'no_answer'
}
