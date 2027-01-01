// What an app sends as HTML, as a post here says it: markdown. Linear in the length, as it runs in the main thread.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { sanitize } from '@rsc/render/src/render.ts'
import { DomainError } from '../domain/types.ts'
import { webUrl } from '../webmentions/rules.ts'

const RULE = '\uE000' // stands for <hr>, which the sanitizer does not know
// What the sanitizer would take away together with what it says: blocks (their words would stick together), films and frames.
const FIRST: [RegExp, string][] = [
  [/\uE000/g, ''],
  [/(\ssrc=["']?)\/\//gi, '$1https://'],
  [/<(?:iframe|video|audio|embed|source)\b[^<>]*?\ssrc=["']?(https?:[^"'\s<>]*)[^<>]*>/gi, '<p>$1</p>'],
  [/<(?:b|strong)(?=[^<>]*font-weight:\s*(?:normal|400))[^<>]*>/gi, '<span>'], // Google Docs puts one around everything
  [/<(\/?)(?:div|section|article|aside|header|footer|main|figure|figcaption|address|dl|dt|dd|summary|details)(?=[\s/>])/gi, '<$1p'],
  [/<(\/?)h[56](?=[\s>])/gi, '<$1h4'],
  [/<(\/?)(?:s|strike)(?=[\s>])/gi, '<$1del'],
  [/<hr(?=[\s/>])[^<>]*>/gi, `<p>${RULE}</p>`],
]
const SIGNS: Record<string, string> = { strong: '**', b: '**', em: '*', i: '*', del: '~~' }
const BLOCKS = new Set(['p', 'blockquote', 'pre', 'table', 'h1', 'h2', 'h3', 'h4'])

const attr = (e: Tree.Element, name: string): string => e.attrs.find((a) => a.name === name)?.value ?? ''
// As it stands there, for code. An editor may put each line in a block.
function wordsOf(e: Tree.Element): string {
  const out: string[] = [], queue: (Tree.Node | '\n')[] = [e]
  const line = (): void => { if (out.length && !out.at(-1)!.endsWith('\n')) out.push('\n') }
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (node === '\n') line()
    else if (node.nodeName === '#text') { if ((node as Tree.TextNode).value) out.push((node as Tree.TextNode).value) }
    else if (node.nodeName === 'br') out.push('\n')
    else if ('childNodes' in node) {
      if (node.nodeName === 'p') { line(); queue.push('\n') }
      for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push(node.childNodes[i])
    }
  }
  return out.join('')
}
const fence = (code: string, least: number): string => '`'.repeat((code.match(/`+/g) ?? []).reduce((most, run) => Math.max(most, run.length + 1), least))
const address = (url: string): string => new URL(url).href.replace(/[()|]/g, (p) => `%${p.charCodeAt(0).toString(16).toUpperCase()}`)

// What would be a sign of markdown and is a word here. Addresses stay as they are.
const plain = (words: string, inLink: boolean): string =>
  words.replace(/https?:\/\/[^\s<]+|[*`]|<(?=[a-z/!?])|\](?=[([])|[[\]]/gi, (m, at: number) => (m.length > 1 || (!inLink && (m === '[' || (m === ']' && !/[([]/.test(words[at + 1] ?? '')))) ? m : `\\${m}`))
// The same at the start of a line, where more of them are.
const atStart = (words: string): string => words
  .replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\')
  .replace(/^(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|>|-{2,}|=+\s*$|_{3}|~{3}|\||\[[^\]]{0,999}\]:)/, '\\')

const isLetter = (c: string): boolean => /[\p{L}\p{N}]/u.test(c), isMark = (c: string): boolean => /[\p{P}\p{S}]/u.test(c)

// most: it stops soon after that many characters, as nobody takes more. taken: pictures that do not stay in the text.
export function markdownOf(html: string, most: number, taken: (url: string, alt: string) => boolean = () => false): string {
  let out = ''
  const before: { first: string | null; rest: string }[] = [] // what each line starts with: a quote, a list item
  const marks: { open: string; close: string; shown: boolean }[] = []
  const lists: (number | null)[] = [] // the next number of each, or null
  let breaks = 0, space = '', lead = '', cells = 0, widest = 0, rows = 0, inCell = false, inTable = 0, inHeading = 0, links = 0
  let tail = '', closed = false // the last character of the words so far, and whether a sign closed since

  const gap = (lines: number): void => { if (inCell) space ||= ' '; else breaks = Math.max(breaks, lines) }
  const close = (m: { close: string; shown: boolean }): void => {
    if (!m.shown) return
    out += m.close
    m.shown = false
    if (m.close.startsWith(']')) { tail = ')'; closed = false } else closed = true
  }
  // A sign does not reach over the end of a line: what is bold is so in each line of its own.
  const closeAll = (): void => { for (const m of [...marks].reverse()) close(m) }
  const newLines = (count: number): void => {
    closeAll()
    if (count > 1) {
      const own = before.findIndex((b) => b.first !== null)
      out += `\n${before.slice(0, own < 0 ? undefined : own).map((b) => b.rest).join('').trimEnd()}`
    }
    if (count) out += '\n'
    for (const b of before) { out += b.first ?? b.rest; b.first = null }
    tail = ''
  }
  // sign: no words, so nothing is bold there.
  const put = (words: string, kind: 'words' | 'code' | 'sign' = 'code'): void => {
    const starts = !out || breaks > 0
    if (starts) newLines(out ? breaks : 0)
    const opens = kind === 'sign' ? [] : marks.filter((m) => !m.shown), signed = opens.some((m) => m.open !== '['), head = opens.some((m) => m.open === '[') ? '[' : words[0]
    if (!starts) {
      // `**Note:**text` is not bold in markdown, and neither is `text**(a)**`: there a space has to be.
      out += space || ((closed && isMark(tail) && isLetter(head)) || (signed && isLetter(tail) && isMark(head)) ? ' ' : '')
    }
    breaks = 0
    space = ''
    closed = false
    out += lead
    for (const m of opens) { out += m.open; m.shown = true }
    out += kind === 'words' && starts && !lead && !opens.length ? atStart(words) : words
    lead = ''
    tail = words.at(-1)!
  }
  const say = (value: string, next: Tree.Node | (() => void) | undefined): void => {
    if (value.trim() === RULE) { put('---', 'sign'); breaks = 2; return }
    const bare = value.trim(), gapOf = (s: string): string => (s === '' ? '' : /[ \t\n\f\r]/.test(s) ? ' ' : s[0]) // one that does not break stays one
    if (!bare) { space ||= gapOf(value); return }
    const from = value.indexOf(bare)
    space ||= gapOf(value.slice(0, from))
    let text = plain(bare.replace(/[ \t\n\f\r]+/g, ' '), links > 0)
    if (text.endsWith('!') && typeof next === 'object' && next.nodeName === 'a') text = `${text.slice(0, -1)}\\!` // or the link would be a picture
    put(inCell ? text.replace(/\|/g, '\\|') : text, 'words')
    space = gapOf(value.slice(from + bare.length))
  }

  const queue: (Tree.Node | (() => void))[] = [parse(sanitize(FIRST.reduce((all, [tag, as]) => all.replace(tag, as), html)))]
  const after = (work: () => void): void => void queue.push(work)
  const marked = (open: string, end: string): void => {
    const mark = { open, close: end, shown: false }
    marks.push(mark)
    after(() => { close(mark); marks.splice(marks.indexOf(mark), 1) })
  }
  for (let node = queue.pop(); node && out.length <= most; node = queue.pop()) {
    if (typeof node === 'function') { node(); continue }
    if (node.nodeName === '#text') { say((node as Tree.TextNode).value, queue.at(-1)); continue }
    if (!('childNodes' in node)) continue
    const tag = node.nodeName, e = node as Tree.Element
    if (tag === 'br') { if (inHeading || inCell) space ||= ' '; else breaks = Math.min(breaks + 1, 2); continue }
    if (tag === 'img') {
      const src = attr(e, 'src'), alt = attr(e, 'alt').replace(/\s+/g, ' ').trim()
      if (!webUrl(src)) throw new DomainError('A picture in the text has no web address. Upload it first.')
      if (!taken(new URL(src).href, alt)) put(`![${alt.replace(/[[\]\\|<`*]/g, '\\$&')}](${address(src)})`)
      continue
    }
    if (tag === 'code' || (tag === 'pre' && inCell)) {
      const code = wordsOf(e).replace(/\s+/g, ' ').trim(), by = fence(code, 1), air = /^`|`$/.test(code) ? ' ' : ''
      if (code) put(`${by}${air}${inCell ? code.replace(/\|/g, '\\|') : code}${air}${by}`)
      continue
    }
    if (tag === 'pre') {
      const code = wordsOf(e).replace(/\r\n?/g, '\n').replace(/^\n/, '').trimEnd(), by = fence(code, 3), inner = e.childNodes.find((c): c is Tree.Element => c.nodeName === 'code')
      gap(2)
      if (code) {
        put(by + (/(?:^|\s)language-([\w+#-]+)/.exec(inner ? attr(inner, 'class') : '')?.[1] ?? ''), 'sign')
        const start = `\n${before.map((b) => b.rest).join('')}`, lines = [...code.split('\n'), by]
        if (lines.length * start.length + out.length > most) return 'x'.repeat(most + 1)
        out += lines.map((line) => start + line).join('')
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
      const added = !inCell
      if (added) before.push({ first, rest: tag === 'li' ? ' '.repeat(first.length) : first })
      after(() => { if (added) before.pop(); if (tag === 'li') gap(1) })
    } else if (tag === 'table') {
      if (++inTable === 1) { rows = 0; widest = columnsOf(e) }
      after(() => { inTable-- })
    } else if (tag === 'tr') {
      gap(1)
      if (inTable === 1) {
        cells = 0
        after(() => {
          if (!cells) return
          // A cell beyond those of the first row would not be shown.
          if (++rows === 1) out += `${'  |'.repeat(widest - cells)}\n${before.map((b) => b.rest).join('')}|${' --- |'.repeat(widest)}`
          gap(1)
        })
      }
    } else if (tag === 'td' || tag === 'th') {
      if (inTable !== 1) space ||= ' '
      else {
        if (!cells) put('|', 'sign')
        cells++
        out += ' '
        space = tail = ''
        closed = false
        inCell = true
        after(() => { closeAll(); inCell = false; space = ''; out += ' |' })
      }
    } else if (SIGNS[tag] && !marks.some((m) => m.open === SIGNS[tag])) marked(SIGNS[tag], SIGNS[tag])
    else if (tag === 'a' && !links) {
      const page = webUrl(attr(e, 'href')), words = wordsOf(e).trim()
      // An address that stands there as it is stays so.
      if (page && webUrl(/^https?:/i.test(words) ? words : `http://${words}`)?.href !== page.href) {
        links++
        after(() => { links-- })
        marked('[', `](${address(attr(e, 'href'))})`)
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push(node.childNodes[i])
  }
  return out
}

// The cells of its longest row; those of a table inside it are not its own.
function columnsOf(table: Tree.Element): number {
  let most = 0
  const queue: Tree.Node[] = [...table.childNodes]
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (node.nodeName === 'tr') most = Math.max(most, (node as Tree.Element).childNodes.filter((c) => c.nodeName === 'td' || c.nodeName === 'th').length)
    else if (/^t(head|body)$/.test(node.nodeName)) for (const c of (node as Tree.Element).childNodes) queue.push(c)
  }
  return most
}
