// What a hashtag is, for core and web alike: the letters of any script, digits and _, after a space, a comma or an
// opening bracket, and not only digits. #TidePools and #tidepools are the same tag.
export const HASHTAG = /(?<![^\s\p{Ps}\p{Pi},])#([\p{L}\p{M}\p{N}_]+)/gu
const MAX = 64 // as on Bluesky
export const tagKey = (word: string): string => word.normalize('NFKC').toLowerCase()
// Also by its key, which is its address: ½ is a number, and its key, 1⁄2, is none of those signs.
export const isTag = (word: string): boolean => word.length <= MAX && /[^\p{N}_]/u.test(word) && [word, tagKey(word)].every((w) => /^[\p{L}\p{M}\p{N}_]+$/u.test(w))
export const MAX_TAGS = 50 // in one post: a stranger's can hold any number
export const tagPath = (word: string): string => `/tag/${encodeURIComponent(tagKey(word))}`

// A category as a hashtag: "web design" is webdesign, and of "travel/north sea" the last part counts, as in Indiekit.
export function tagOf(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > 1000 || /^https?:/i.test(name)) return null
  const word = name.split('/').at(-1)!.replace(/[^\p{L}\p{M}\p{N}_]/gu, '')
  return isTag(word) ? word : null
}

const INLINE = new Set(['a', 'b', 'code', 'del', 'em', 'i', 'span', 'strong'])

// The pieces of sanitized HTML: a tag, or words with what stands before them. In the sanitizer's output every < of a
// text is written as &lt;, so this stays linear.
function* piecesOf(html: string): Generator<{ tag: string | null; raw: string; before: string; closed: boolean; linked: boolean }> {
  let before = '', code = 0, link = 0
  for (const [raw] of html.matchAll(/<[^>]*>|[^<]+|</g)) {
    const m = /^<(\/?)([a-z0-9]+)/i.exec(raw)
    if (!m) {
      yield { tag: null, raw, before, closed: code > 0, linked: link > 0 }
      if (raw[0] !== '<') before = raw.slice(-1)
      continue
    }
    const tag = m[2].toLowerCase(), step = m[1] ? -1 : 1
    if (tag === 'code' || tag === 'pre') code = Math.max(0, code + step)
    if (tag === 'a') link = Math.max(0, link + step)
    if (!INLINE.has(tag)) before = ''
    yield { tag: m[1] + tag, raw, before, closed: code > 0, linked: link > 0 }
  }
}
const withBefore = (before: string, words: string, each: (word: string, whole: string) => string): string =>
  (before + words).replace(HASHTAG, (whole, word: string) => (isTag(word) ? each(word, whole) : whole)).slice(before.length)

// Every hashtag that is no link yet becomes one, up to MAX_TAGS: a link is longer than its word, and a text of 5 MB can be
// nothing but hashtags. Only for HTML that has passed the gate (render.ts): a word of letters
// and digits is all that is put in.
export function linkTags(html: string): string {
  if (!html.includes('#')) return html
  let out = '', links = 0
  for (const { tag, raw, before, closed, linked } of piecesOf(html)) {
    out += tag !== null || closed || linked || links >= MAX_TAGS ? raw : withBefore(before, raw, (word, whole) => (links++ >= MAX_TAGS ? whole : `<a href="${tagPath(word)}" rel="tag">${whole}</a>`))
  }
  return out
}

// The hashtags of sanitized HTML, each once, as it was first written. Also where the whole text of a link is one.
export function tagsIn(html: string): string[] {
  if (!html.includes('#')) return []
  const found = new Map<string, string>(), add = (word: string): void => { if (!found.has(tagKey(word))) found.set(tagKey(word), word) }
  let label = ''
  for (const { tag, raw, before, closed, linked } of piecesOf(html)) {
    if (tag === 'a') label = ''
    else if (tag === '/a') {
      const word = /^\s*#([\p{L}\p{M}\p{N}_]+)\s*$/u.exec(label)?.[1]
      if (word && isTag(word)) add(word)
    } else if (tag === null && linked) label = (label + raw).slice(0, 200)
    else if (tag === null && !closed) withBefore(before, raw, (word, whole) => { add(word); return whole })
  }
  return [...found.values()]
}

// A text whose last paragraph is only hashtags: what stands before it, and those.
export function splitTags(text: string): { body: string; tags: string[] } {
  const cut = text.trimEnd(), at = cut.lastIndexOf('\n\n'), last = cut.slice(at < 0 ? 0 : at + 2).split(/\s+/)
  const tags = last.map((w) => (w.startsWith('#') && isTag(w.slice(1)) ? w.slice(1) : null))
  return tags.every((t) => t !== null) ? { body: at < 0 ? '' : cut.slice(0, at).trimEnd(), tags } : { body: text, tags: [] }
}
