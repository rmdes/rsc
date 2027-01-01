// What an app sends as HTML, as a post here says it: markdown. Linear in the length, as it runs in the main thread.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { sanitize } from '@rsc/render/src/render.ts'
import { webUrl } from '../webmentions/rules.ts'

// Blocks that the sanitizer does not know lose their place with their tag: their words would stick together.
const NAMED: [RegExp, string][] = [
  [/<(\/?)(?:div|section|article|aside|header|footer|main|figure|figcaption|address|dl|dt|dd|summary|details)(?=[\s/>])/gi, '<$1p'],
  [/<(\/?)h[56](?=[\s>])/gi, '<$1h4'],
  [/<(\/?)(?:s|strike)(?=[\s>])/gi, '<$1del'],
  [/<hr(?=[\s/>])[^<>]*>/gi, '<p>---</p>'],
]
const SIGNS: Record<string, string> = { strong: '**', b: '**', em: '*', i: '*', del: '~~' }
const BLOCKS = new Set(['p', 'blockquote', 'pre', 'table', 'h1', 'h2', 'h3', 'h4'])

const attr = (e: Tree.Element, name: string): string => e.attrs.find((a) => a.name === name)?.value ?? ''
// As it stands there, for code.
function wordsOf(e: Tree.Element): string {
  const out: string[] = [], queue: Tree.Node[] = [e]
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (node.nodeName === '#text') out.push((node as Tree.TextNode).value)
    else if (node.nodeName === 'br') out.push('\n')
    else if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push(node.childNodes[i])
  }
  return out.join('')
}
const fence = (code: string, least: number): string => '`'.repeat(Math.max(least, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)))
const address = (url: string): string => url.replace(/[()]/g, (p) => (p === '(' ? '%28' : '%29'))

// most: it stops soon after that many characters, as nobody takes more.
export function markdownOf(html: string, most: number): string {
  let out = ''
  const before: { first: string | null; rest: string }[] = [] // what each line starts with: a quote, a list item
  const marks: { open: string; close: string; shown: boolean }[] = []
  const lists: (number | null)[] = [] // the next number of each, or null
  let breaks = 0, space = false, lead = '', cells = 0, inCell = false, inTable = 0, inHeading = 0, links = 0
  const rows: number[] = []

  const gap = (lines: number): void => { if (inCell) space = true; else breaks = Math.max(breaks, lines) }
  // A sign does not reach over the end of a line: what is bold is so in each line of its own.
  const closeMarks = (): void => { for (const m of [...marks].reverse()) if (m.shown) { out += m.close; m.shown = false } }
  const newLines = (count: number): void => {
    closeMarks()
    if (count > 1) {
      const own = before.findIndex((b) => b.first !== null)
      out += `\n${before.slice(0, own < 0 ? undefined : own).map((b) => b.rest).join('').trimEnd()}`
    }
    if (count) out += '\n'
    for (const b of before) { out += b.first ?? b.rest; b.first = null }
  }
  // sign: no words, so nothing is bold there.
  const put = (words: string, sign = false): void => {
    if (!out || breaks) newLines(out ? breaks : 0)
    else if (space) out += ' '
    breaks = 0
    space = false
    out += lead
    lead = ''
    if (!sign) for (const m of marks) if (!m.shown) { out += m.open; m.shown = true }
    out += words
  }
  const say = (value: string): void => {
    const words = value.replace(/[ \t\n\f\r]+/g, ' '), bare = words.trim()
    if (words.startsWith(' ')) space = true
    if (!bare) return
    let text = bare.replace(/<(?=[a-z/!?])/gi, '\\<') // words about HTML are no HTML
    if (links) text = text.replace(/[[\]]/g, '\\$&')
    put(inCell ? text.replace(/\|/g, '\\|') : text)
    space = words.endsWith(' ')
  }

  const queue: (Tree.Node | (() => void))[] = [parse(sanitize(NAMED.reduce((all, [tag, as]) => all.replace(tag, as), html)))]
  const after = (work: () => void): void => void queue.push(work)
  const marked = (open: string, close: string): void => {
    const mark = { open, close, shown: false }
    marks.push(mark)
    after(() => { if (mark.shown) out += close; marks.splice(marks.indexOf(mark), 1) })
  }
  for (let node = queue.pop(); node && out.length <= most; node = queue.pop()) {
    if (typeof node === 'function') { node(); continue }
    if (node.nodeName === '#text') { say((node as Tree.TextNode).value); continue }
    if (!('childNodes' in node)) continue
    const tag = node.nodeName, e = node as Tree.Element
    if (tag === 'br') { if (inHeading || inCell) space = true; else breaks = Math.min(breaks + 1, 2); continue }
    if (tag === 'img') {
      if (webUrl(attr(e, 'src'))) put(`![${attr(e, 'alt').replace(/\s+/g, ' ').trim().replace(/[[\]\\|<]/g, '\\$&')}](${address(new URL(attr(e, 'src')).href)})`)
      continue
    }
    if (tag === 'code' || (tag === 'pre' && inCell)) {
      const code = wordsOf(e).replace(/\s+/g, ' ').trim(), by = fence(code, 1), air = /^`|`$/.test(code) ? ' ' : ''
      if (code) put(`${by}${air}${inCell ? code.replace(/\|/g, '\\|') : code}${air}${by}`)
      continue
    }
    if (tag === 'pre') {
      const code = wordsOf(e).replace(/\r\n?/g, '\n').replace(/^\n|\n+$/g, ''), by = fence(code, 3), inner = e.childNodes.find((c): c is Tree.Element => c.nodeName === 'code')
      gap(2)
      if (code.trim()) {
        put(by + (/(?:^|\s)language-([\w+#-]+)/.exec(inner ? attr(inner, 'class') : '')?.[1] ?? ''), true)
        const start = `\n${before.map((b) => b.rest).join('')}`
        if ((code.split('\n').length * start.length) + out.length > most + code.length) return 'x'.repeat(most + 1)
        out += [...code.split('\n'), by].map((line) => start + line).join('')
      }
      gap(2)
      continue
    }
    if (BLOCKS.has(tag) || ((tag === 'ul' || tag === 'ol') && !lists.length)) { gap(2); after(() => gap(2)) }
    if (/^h[1-4]$/.test(tag) && !inCell) {
      lead = `${'#'.repeat(Number(tag[1]))} `
      inHeading++
      after(() => { lead = ''; inHeading-- })
    } else if (tag === 'ul' || tag === 'ol') {
      gap(1)
      lists.push(tag === 'ol' ? 1 : null)
      after(() => { lists.pop(); gap(1) })
    } else if (tag === 'blockquote' || tag === 'li') {
      let first = '> '
      if (tag === 'li') {
        const n = lists.at(-1) ?? null
        first = n === null ? '- ' : `${n}. `
        if (n !== null) lists[lists.length - 1] = n + 1
        gap(1)
      }
      if (!inCell) before.push({ first, rest: tag === 'li' ? ' '.repeat(first.length) : first })
      const added = !inCell
      after(() => { if (added) before.pop(); if (tag === 'li') gap(1) })
    } else if (tag === 'table') {
      inTable++
      if (inTable === 1) rows.length = 0
      after(() => { inTable-- })
    } else if (tag === 'tr' && inTable === 1) {
      gap(1)
      cells = 0
      after(() => {
        if (!cells) return
        rows.push(cells)
        if (rows.length === 1) out += `\n${before.map((b) => b.rest).join('')}|${' --- |'.repeat(cells)}`
        gap(1)
      })
    } else if ((tag === 'td' || tag === 'th') && inTable === 1) {
      if (!cells) put('|', true)
      cells++
      out += ' '
      space = false
      inCell = true
      after(() => { closeMarks(); inCell = false; space = false; out += ' |' })
    } else if (SIGNS[tag] && !marks.some((m) => m.open === SIGNS[tag])) marked(SIGNS[tag], SIGNS[tag])
    else if (tag === 'a' && !links) {
      const page = webUrl(attr(e, 'href')), words = wordsOf(e).trim()
      // An address that stands there as it is stays so.
      if (page && webUrl(/^https?:/i.test(words) ? words : `http://${words}`)?.href !== page.href) {
        links++
        after(() => { links-- })
        marked('[', `](${address(new URL(attr(e, 'href')).href)})`)
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push(node.childNodes[i])
  }
  return out
}
