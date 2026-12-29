import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import type { Nodes } from 'mdast'
import { overBudget } from './render.ts'

// `@paul` in a post's markdown becomes a link to that person's profile, and back when the
// post is edited. The source is changed in place: the parser only says which stretches are
// code, links, images, definitions or HTML, because text nodes do not match the source
// (quotes, lists, entities). A text the renderer would show plain is left as it is.

// Profile address of a name (always lower case), or null for "leave it as text".
export type Resolve = (handle: string) => string | null

const parser = unified().use(remarkParse).use(remarkGfm)
const CLOSED = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'definition', 'html', 'footnoteReference'])
// Not after `!`: `!@paul` would become an image. Not before `**` and a letter: behind a link
// the emphasis would no longer close there, as in `**@paul**さん`.
// ponytail: rarer punctuation can still change emphasis (`@paul**<b>x**`).
const NAME = /(?<![\p{L}\p{M}\p{N}@./\\^!-])@([a-z0-9-]{1,64})(?![\p{L}\p{M}\p{N}@-]|[._][\p{L}\p{N}]|[*_~]+[\p{L}\p{N}])/giu
const MAX_PEOPLE = 10

interface Zone { start: number; end: number; node?: Nodes }

// The stretches of the source where a name is not a name, in order; null when the text is
// over the renderer's limits or cannot be parsed.
function closedZones(markdown: string): Zone[] | null {
  if (!fits(markdown)) return null
  let root: Nodes
  try {
    root = parser.parse(markdown)
  } catch {
    return null
  }
  const zones: Zone[] = []
  const todo: Nodes[] = [root]
  for (let node = todo.pop(); node; node = todo.pop()) {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (CLOSED.has(node.type)) {
      if (start !== undefined && end !== undefined) zones.push({ start, end, node })
      continue
    }
    if (!('children' in node)) continue
    // Closed from here to the next child with a position: the label of a footnote, or
    // text in which GFM found a link late and did not say where.
    let from = node.type === 'footnoteDefinition' ? start : undefined
    let last = start ?? 0
    for (const child of node.children) {
      if (child.position) {
        if (from !== undefined) zones.push({ start: from, end: child.position.start.offset ?? last })
        from = undefined
        last = child.position.end.offset ?? last
      } else if (child.type === 'link') from ??= last
      todo.push(child)
    }
    if (from !== undefined) zones.push({ start: from, end: end ?? markdown.length })
  }
  return zones.sort((a, b) => a.start - b.start)
}

function fits(markdown: string): boolean {
  return !overBudget(markdown.replace(/\r\n?/g, '\n'))
}

// Name and address of a link that reads `@name` and leads to /u/<that name>.
function mentionOf(node: Nodes | undefined): { handle: string; address: string } | null {
  if (node?.type !== 'link') return null
  const text = node.children
  const name = text.length === 1 && text[0].type === 'text' ? /^@([a-z0-9-]{1,64})$/i.exec(text[0].value) : null
  if (!name || !/^https?:/i.test(node.url) || !URL.canParse(node.url)) return null
  const handle = name[1].toLowerCase()
  const url = new URL(node.url)
  return url.pathname === `/u/${handle}` ? { handle, address: `${url.origin}/u/${handle}` } : null
}

export function linkMentions(markdown: string, resolve: Resolve): string {
  if (!markdown.includes('@')) return markdown
  const zones = closedZones(markdown)
  if (!zones) return markdown
  const people = new Set<string>()
  const known = new Map<string, string | null>()
  let out = ''
  let done = 0 // the source up to here is in `out`
  let next = 0
  for (const match of markdown.matchAll(NAME)) {
    // Links that are mentions already count as people, so linking twice changes nothing.
    for (; next < zones.length && zones[next].end <= match.index; next++) {
      const mention = mentionOf(zones[next].node)
      if (mention) people.add(mention.address)
    }
    if (next < zones.length && zones[next].start <= match.index) continue
    // `[docs]@paul`: the new link would take the place of the address `[docs]` refers to.
    if (next > 0 && zones[next - 1].end === match.index && zones[next - 1].node?.type === 'linkReference') continue
    const handle = match[1].toLowerCase()
    let address = known.get(handle)
    if (address === undefined) known.set(handle, (address = resolve(handle)))
    if (address === null || (people.size >= MAX_PEOPLE && !people.has(address))) continue
    people.add(address)
    out += `${markdown.slice(done, match.index)}[${match[0]}](${address})`
    done = match.index + match[0].length
  }
  out += markdown.slice(done)
  return fits(out) ? out : markdown
}

// For the edit form: the links linkMentions would make again, as plain names. All of them
// or none: the result must link back to the same text.
export function shortenMentions(markdown: string, resolve: Resolve): string {
  let out = ''
  let done = 0
  for (const { start, end, node } of closedZones(markdown) ?? []) {
    const mention = mentionOf(node)
    if (!mention || resolve(mention.handle) !== mention.address) continue
    const name = markdown.slice(start + 1, start + 2 + mention.handle.length)
    if (markdown.slice(start, end) !== `[${name}](${mention.address})`) continue
    out += markdown.slice(done, start) + name
    done = end
  }
  if (done === 0) return markdown
  out += markdown.slice(done)
  return linkMentions(out, resolve) === linkMentions(markdown, resolve) ? out : markdown
}

// Whom a text already links to: handle → address. The first of a name wins.
export function mentionedAddresses(markdown: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const { node } of closedZones(markdown) ?? []) {
    const mention = mentionOf(node)
    if (mention && !found.has(mention.handle)) found.set(mention.handle, mention.address)
  }
  return found
}
