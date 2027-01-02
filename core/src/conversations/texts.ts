// A feed without its CDATA and comments, so that only its own markup is left to look at. From the end of one to the next: a stranger could
// else keep the server busy with openings inside a text, or with openings that have no end.
export function withoutTexts(doc: string): string {
  const openings = /<!\[CDATA\[|<!--/g
  let out = '', from = 0
  for (let m = openings.exec(doc); m; m = openings.exec(doc)) {
    const close = m[0] === '<!--' ? '-->' : ']]>', end = doc.indexOf(close, openings.lastIndex)
    if (end === -1) break
    out += doc.slice(from, m.index)
    from = openings.lastIndex = end + close.length
  }
  return out + doc.slice(from)
}
