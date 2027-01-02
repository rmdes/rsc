// A feed without its CDATA and comments, so that only its own markup is left to look at. From one to the next: a search for an end that is
// missing would begin anew at each opening, which a stranger could use to keep the server busy.
export function withoutTexts(doc: string): string {
  let out = '', from = 0
  for (const [open] of doc.matchAll(/<!\[CDATA\[|<!--/g)) {
    const at = doc.indexOf(open, from)
    if (at === -1) continue // inside the one before
    const close = open === '<!--' ? '-->' : ']]>', end = doc.indexOf(close, at + open.length)
    if (end === -1) break
    out += doc.slice(from, at)
    from = end + close.length
  }
  return out + doc.slice(from)
}
