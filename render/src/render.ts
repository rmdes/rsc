import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkEmoji from 'remark-emoji'
import remarkRehype from 'remark-rehype'
import rehypeHighlight from 'rehype-highlight'
import rehypeStringify from 'rehype-stringify'
import sanitizeHtml from 'sanitize-html'
import { visit } from 'unist-util-visit'
import type { Element, Root, Text } from 'hast'

// THE XSS gate — the only one. core (domain/feed.ts) and web
// (lib/server/render.ts) both import this module; there is no second copy.
// Two exports, deliberately NOT equivalent: renderMarkdown parses as markdown
// (a raw-HTML block dies at the parser before the sanitizer runs); sanitize
// cleans untrusted HTML directly (benign text survives). SANITIZE_CONFIG is
// unexported on purpose: nothing outside the gate can read or alter it.

// SEC-4: HTML we GENERATE from local composes never ships dirty. Raw HTML
// written in markdown dies at the parser (remark-rehype default drops it —
// never set allowDangerousHtml) AND the sanitizer still runs after: defense
// in depth. Remote content is never routed through this: pass-through
// applies to OTHERS' content, not to HTML we author ourselves.
// (SEC-4 describes the renderMarkdown path. sanitize() below is the separate,
// deliberate path for remote HTML displayed by web.)
const SANITIZE_CONFIG: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'a', 'em', 'strong', 'b', 'i', 'blockquote', 'code', 'pre', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'img', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'del', 'span'],
  allowedAttributes: { a: ['href', 'rel'], img: ['src', 'alt', 'loading'] },
  // The ONLY class surface: highlight.js tokens. allowedClasses is the whole
  // mechanism — `class` must never join allowedAttributes (that would open
  // arbitrary class values). Bare `hljs*` on code is deliberate: rehype-
  // highlight emits a bare class="hljs" there that `hljs-*` would miss.
  allowedClasses: { code: ['hljs*', 'language-*'], span: ['hljs-*'] },
  allowedSchemes: ['http', 'https'],
  allowProtocolRelative: false,
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noreferrer' }),
    img: sanitizeHtml.simpleTransform('img', { loading: 'lazy' }),
  },
}

// I1 (final review): rehype-highlight is sync CPU work — a 1MB fenced block
// costs ~10s of sync CPU (measured), and this pipeline runs on every read
// (timeline load, SSE frame enrichment) over input a followed feed's
// source:markdown fully controls, with no size cap on local compose either.
// Ceiling picked well above any real code paste. This is a per-DOCUMENT
// budget, not per fence: many sub-limit fences sum linearly (~10ms/KB), so
// a 5MB remote item packed with 9.9k fences would otherwise still stall the
// loop for ~50s. Once the budget is spent, remaining fences render as plain
// <pre><code>, not highlighted.
const HIGHLIGHT_MAX_CHARS = 10_000

// Runs before rehypeHighlight so an over-budget fence never reaches lowlight.
// 'no-highlight' is the class rehype-highlight itself recognizes as skip
// (see language() in rehype-highlight/lib/index.js); sanitize-html then
// strips it since it's not in allowedClasses, so it never reaches output.
function skipOversizedFences() {
  return (tree: Root) => {
    let budget = HIGHLIGHT_MAX_CHARS
    visit(tree, 'element', (node: Element, _index, parent) => {
      if (node.tagName !== 'code' || !parent || parent.type !== 'element' || parent.tagName !== 'pre') return
      let length = 0
      visit(node, 'text', (text: Text) => {
        length += text.value.length
      })
      budget -= length
      if (budget < 0) {
        const className = Array.isArray(node.properties.className) ? node.properties.className : []
        node.properties.className = [...className, 'no-highlight']
      }
    })
  }
}

// Plugin order is load-bearing; the canonical fixture in
// core/test/render.test.ts pins the output. Everything here is sync: web's SSE
// path (renderPostHtml, below) cannot await, so an
// async plugin is a defect.
const pipeline = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(remarkEmoji) // accessible stays default-off: emoji must be bare text
  .use(remarkRehype)
  .use(skipOversizedFences)
  .use(rehypeHighlight) // detect stays default-off: unlabeled fences render plain
  .use(rehypeStringify)

// This runs, sync, on every read, and the parser is quadratic in some markup and in
// nesting: 100 000 characters of `**a*` took 30 s, and ~2 KB of `>` overflowed the
// stack. Prose is cheap at any length, so what is limited is markup (punctuation and
// line breaks; combining marks are letters), nesting and, last, size. Beyond a limit a
// document shows as plain text. The busiest real post on two live instances had 420.
// ponytail: worst shapes left inside the limits take under a second, once (cached).
const MARKUP_MAX = 5_000
const MARKDOWN_MAX_CHARS = 100_000
const MARKUP = /[^\p{L}\p{M}\p{N}\s]|\n/gu
// A line opening 20 quotes or lists at once, or indented as deep as 100 of them. A
// drawn rule (`- - - -`) is one line of one character and nests nothing.
const DEEP = /^(?![ ]{0,3}([-*])(?:[ \t]*\1)*[ \t]*$)(?:[ \t]{200}|(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t])){20})/m

// Expects "\n" line ends, see render().
export function overBudget(markdown: string): boolean {
  return markdown.length > MARKDOWN_MAX_CHARS || (markdown.match(MARKUP)?.length ?? 0) > MARKUP_MAX || DEEP.test(markdown)
}

// The same words, no markup: paragraphs and line breaks only.
function plainHtml(text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return escaped.split(/\n{2,}/).map((p) => `<p>${p.replaceAll('\n', '<br />')}</p>`).join('\n')
}

function render(source: string): string {
  // CR and CRLF end a line in markdown too; one spelling, so none slips past the count.
  const markdown = source.replace(/\r\n?/g, '\n')
  if (!overBudget(markdown)) {
    try {
      return sanitizeHtml(String(pipeline.processSync(markdown)), SANITIZE_CONFIG)
    } catch {
      // Whatever the limits miss, one post must not take down every page and feed
      // that lists it.
    }
  }
  return sanitizeHtml(plainHtml(markdown), SANITIZE_CONFIG)
}

export interface PictureInText { url: string; alt: string; start: number; end: number }
// The pictures in a markdown text, as its parser sees them (none in code). start and end: with what holds nothing else, as a link or a list item.
export function picturesIn(markdown: string): PictureInText[] {
  if (overBudget(markdown.replace(/\r\n?/g, '\n'))) return []
  type Part = { type: string; url?: string; alt?: string | null; children?: Part[]; position?: { start: { offset?: number }; end: { offset?: number } } }
  const found: PictureInText[] = []
  const read = (node: Part, around: Part): void => {
    if (node.type === 'image') found.push({ url: node.url ?? '', alt: node.alt ?? '', start: around.position!.start.offset!, end: around.position!.end.offset! })
    for (const child of node.children ?? []) read(child, node.children!.length === 1 && node.type !== 'root' && node.type !== 'tableCell' ? around : child)
  }
  const root = unified().use(remarkParse).use(remarkGfm).parse(markdown) as Part
  read(root, root)
  return found
}

// Rendering is pure and the same posts are read over and over, so each is paid for
// once. Bounded by total characters held; the least recently used goes first.
const CACHE_MAX_CHARS = 5_000_000
const CACHE_ENTRY_MAX_CHARS = 500_000 // a huge one would push everything else out
const cache = new Map<string, string>()
let cachedChars = 0

// `kind` starts the key: the same text gives different HTML as markdown and as HTML.
function cached(kind: 'markdown:' | 'html:', source: string, make: (source: string) => string): string {
  const key = kind + source
  const hit = cache.get(key)
  const html = hit ?? make(source)
  if (key.length + html.length > CACHE_ENTRY_MAX_CHARS) return html
  if (hit !== undefined) cache.delete(key) // re-added below as the newest
  else cachedChars += key.length + html.length
  cache.set(key, html)
  for (const [k, v] of cache) {
    if (cachedChars <= CACHE_MAX_CHARS) break
    cache.delete(k)
    cachedChars -= k.length + v.length
  }
  return html
}

// Markdown we render: local composes and any item's source:markdown.
export function renderMarkdown(markdown: string): string {
  return cached('markdown:', markdown, render)
}

// Untrusted HTML shown in web (remote posts with no markdown). Note feeds do
// NOT use this: core's feed.ts re-emits remote content untouched — a separate,
// deliberate pass-through contract.
export function sanitize(html: string): string {
  return sanitizeHtml(html, SANITIZE_CONFIG)
}

// Which path a post takes through the gate: source:markdown → local-compose markdown →
// remote HTML. Shared, so a drawn card (core) and the page (web) read the same text.
export function renderPostHtml(post: { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }): string {
  const md = post.contentMarkdown ?? (post.source === 'local' ? post.content : null)
  return md !== null ? renderMarkdown(md) : cached('html:', post.content, sanitize)
}
