import { cut as cutAtWord } from '@rsc/render/src/card-text.ts'

// What a member says about themselves (spec 2026-12-29-profiles). '' and [] mean empty.
export interface ProfileFields { bio: string; role: string; pronouns: string; place: string; links: string[] }
export interface ProfileLink { url: string; verified: boolean }
// avatar is the picture's version, null without one.
export interface PublicProfile { bio: string; role: string; pronouns: string; place: string; links: ProfileLink[]; avatar: string | null }

// Control, invisible and direction-changing characters. U+200C (Persian)
// and U+200D (joined emoji) stay allowed.
export const UNSEEN = /[\x00-\x1F\x7F-\x9F\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/

// The first `max` of a stranger's text, without what UNSEEN names. `size`: what one character counts.
export function cut(v: string | null, max: number, size = (_ch: string): number => 1): string {
  let out = '', n = 0
  for (const ch of v ?? '') {
    if (UNSEEN.test(ch)) continue
    n += size(ch)
    if (n > max) break
    out += ch
  }
  return out.trim()
}

// A stranger's text in one line, without what UNSEEN names; and cut at a word for a card.
export const seen = (v: string | null | undefined): string => [...(v ?? '').slice(0, 20_000)].filter((ch) => !UNSEEN.test(ch) || /\s/.test(ch)).join('').replace(/\s+/g, ' ').trim()
export const short = (v: string | null | undefined, max: number): string | null => cutAtWord(seen(v), max) || null

// Whether a title is only the text again, or a cut of its beginning. A heading the text merely
// begins with is a title, unless nobody marked it as one.
export function isItsText(title: string, text: string, unmarked = false): boolean {
  const stem = title.replace(/(…|\.\.\.)$/, '').trimEnd()
  return text !== '' && text.startsWith(stem) && (unmarked || stem !== title || title === text)
}

export const PROFILE_LIMITS = { bio: 500, role: 100, pronouns: 40, place: 100 } as const
export const MAX_NAME = 200 // UTF-16 units, as PATCH /me counts them
export const MAX_LINKS = 10
const MAX_LINK_CHARS = 2048

// The bio as the hover card shows it.
export const cardBio = (bio: string): string => cutAtWord(bio.replace(/\s+/g, ' ').trim(), 150)

// Without www., port or final dots: every spelling that reaches the same site.
const siteName = (u: URL): string => u.hostname.replace(/\.+$/, '').replace(/^www\./, '')

function parseLink(raw: string, own: string | null): { ok: string } | { error: string } {
  const typed = raw.trim()
  if (typed.length > MAX_LINK_CHARS) return { error: 'link too long' }
  if (UNSEEN.test(typed)) return { error: 'link has invalid characters' }
  const url = URL.canParse(typed) ? new URL(typed) : null
  if (!url || !/^https?:$/.test(url.protocol) || !/[^.]\.[^.]/.test(siteName(url))) return { error: 'link must be a full http or https address' }
  if (url.username || url.password) return { error: 'link must not hold a username or password' }
  // Profile pages carry rel=me themselves, so one could verify itself.
  if (siteName(url) === own) return { error: 'link must not point to this site' }
  return url.href.length > MAX_LINK_CHARS ? { error: 'link too long' } : { ok: url.href }
}

// A whole profile, or the reason to refuse it. A missing field is refused, not emptied.
export function validateProfile(body: Record<string, unknown>, ownHost: string | null): { ok: ProfileFields } | { error: string; field: keyof ProfileFields } {
  const out: ProfileFields = { bio: '', role: '', pronouns: '', place: '', links: [] }
  for (const field of ['bio', 'role', 'pronouns', 'place'] as const) {
    const raw = body[field]
    if (typeof raw !== 'string') return { error: `${field} invalid`, field }
    const v = (field === 'bio' ? raw.replaceAll('\r\n', '\n') : raw).trim()
    if (UNSEEN.test(field === 'bio' ? v.replaceAll('\n', '') : v)) return { error: `${field} has invalid characters`, field }
    if ([...v].length > PROFILE_LIMITS[field]) return { error: `${field} too long`, field }
    out[field] = v
  }
  if (!Array.isArray(body.links)) return { error: 'links invalid', field: 'links' }
  const own = ownHost && URL.canParse(`http://${ownHost}`) ? siteName(new URL(`http://${ownHost}`)) : null
  for (const raw of body.links as unknown[]) {
    if (typeof raw !== 'string') return { error: 'links invalid', field: 'links' }
    if (raw.trim() === '') continue // an unused row of the form
    const link = parseLink(raw, own)
    if ('error' in link) return { ...link, field: 'links' }
    if (out.links.includes(link.ok)) continue
    if (out.links.length === MAX_LINKS) return { error: `at most ${MAX_LINKS} links`, field: 'links' }
    out.links.push(link.ok)
  }
  return { ok: out }
}
