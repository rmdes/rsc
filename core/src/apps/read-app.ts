// Reads the page of an app, in the page thread (domain/page-worker.ts) and nowhere else: the parser is slow on a hostile
// page. Every word there is a stranger's.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { baseOf, isElement, itemsIn } from '../domain/hcard.ts'
import { short } from '../domain/profile.ts'
import type { AppPage } from './client.ts'

const MAX_REDIRECTS = 50

const whole = (v: unknown, base: string): string | null => {
  if (typeof v !== 'string' || v.length > 2048 || !URL.canParse(v, base)) return null
  const u = new URL(v, base)
  return u.hash || u.username || u.password ? null : u.href
}

export function readApp(html: string, page: string): AppPage {
  if (/^\s*\{/.test(html)) {
    const said = JSON.parse(html) as Record<string, unknown>
    // The document must say that it is about this very address, or any JSON on a site would do.
    if (said.client_id !== page) return { name: null, redirects: [] }
    const listed = Array.isArray(said.redirect_uris) ? said.redirect_uris : []
    return { name: typeof said.client_name === 'string' ? short(said.client_name, 60) : null, redirects: listed.slice(0, MAX_REDIRECTS).flatMap((v) => whole(v, page) ?? []) }
  }
  const doc = parse(html), links: string[] = []
  let base: string | null = null, title: string | null = null
  const queue: Tree.ParentNode[] = [doc]
  for (let node = queue.pop(); node; node = queue.pop()) for (const e of node.childNodes) {
    if (!isElement(e)) continue
    const attr = (name: string): string => e.attrs.find((a) => a.name === name)?.value ?? ''
    if (e.tagName === 'base') base ??= attr('href') || null
    // Only in <head>: below it, some sites let others write.
    if (e.tagName === 'link' && (e.parentNode as Tree.Element | null)?.tagName === 'head' && attr('rel').toLowerCase().split(/\s+/).includes('redirect_uri')) links.push(attr('href'))
    if (e.tagName === 'title' && title === null && (e.parentNode as Tree.Element | null)?.tagName === 'head') title = e.childNodes.map((t) => ('value' in t ? t.value : '')).join('')
    queue.push(e)
  }
  const from = baseOf(base, page)
  const app = itemsIn(doc, from).find((i) => i.type?.some((t) => t === 'h-app' || t === 'h-x-app'))
  const said = app?.properties?.name?.[0], name = typeof said === 'string' && said.trim() ? said
    : title?.trim().split(/\s+[—–|·-]\s+/)[0] // "Plume — Micropub for browsers"
  return { name: name ? short(name, 60) : null, redirects: links.slice(0, MAX_REDIRECTS).flatMap((v) => whole(v, from) ?? []) }
}
