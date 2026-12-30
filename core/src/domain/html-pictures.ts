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
