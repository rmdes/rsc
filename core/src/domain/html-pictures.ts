// A picture at most 32px, or not shown: counting pixels, emoji.
const SMALL = /[\s"';](?:(?:width|height)\s*(?:=\s*(?:["']\s*)?(?:[0-2]?\d|3[0-2])(?:\.\d+)?(?:px)?\s*(?=["'\s/>])|:\s*(?:(?:[0-2]?\d|3[0-2])(?:\.\d+)?px|[0-2](?:\.\d+)?em|0)\s*(?=[;"'!\s]))|display\s*:\s*none)/i

// The `&` of `?a=1&amp;width=20` must not read as the start of an attribute.
export const isSmall = (img: string): boolean => SMALL.test(img.replace(/&[#a-z0-9]+;/gi, '&'))

// The pictures a text shows, by address, with their descriptions. The text is a stranger's and
// can be 5 MB: every pattern here stops at the next bracket, so its time grows only with the length.
export function picturesIn(text: string): Map<string, string> {
  const found = new Map<string, string>()
  const put = (src: string, alt: string) => { if (!found.has(src)) found.set(src, alt) }
  for (const [tag] of text.matchAll(/<img\b[^<>]*>/gi)) {
    const src = attribute(tag, 'src')
    if (src) put(src, attribute(tag, 'alt') ?? '')
  }
  for (const [, alt, src] of text.matchAll(/!\[([^[\]]*)\]\(([^\s()<>]+)/g)) put(decode(src), alt)
  return found
}

function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s?=\\s?(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? decode(m[1] ?? m[2]) : null
}
const decode = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&')
