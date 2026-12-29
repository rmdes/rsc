// Finds the webmention endpoint of a page and notifies it. The page and the endpoint are
// chosen by strangers: both pass the address guard.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { FETCH_HEADERS } from '../domain/fetch-page.ts'
import { checkFetchHop, type LookupFn } from '../domain/push-guard.ts'
import { MAX_CHARS, unreadable, type readPageEndpoint as ReadPageEndpoint } from '../domain/read-page.ts'
import { DeadlineError, fetchBounded, raceDeadline, readCappedBody } from '../logical/acquisition.ts'
import { siteOf, webUrl } from './rules.ts'

// none: the page names no endpoint, or can never be read. failed: the endpoint refuses for good.
// later: worth another try.
// stopped: the caller's mayPost said no.
export type SendResult = 'sent' | 'none' | 'stopped' | { failed: string } | { later: string }
// Asked right before the POST, with the page the target led to and the endpoint it names.
export type MayPost = (page: string, endpoint: string) => boolean
export type Notify = (source: string, target: string, mayPost: MayPost) => Promise<SendResult>

// The links of our own HTML, as written: a receiver looks for exactly what it was sent.
export function linksIn(html: string): string[] {
  const found = new Map<string, string>()
  const queue: Tree.ParentNode[] = [parse(html)] // not parseFragment, which is quadratic in the number of paragraphs
  for (let node = queue.pop(); node; node = queue.pop()) {
    const href = 'tagName' in node && node.tagName === 'a' ? node.attrs.find((a) => a.name === 'href')?.value : undefined
    const page = webUrl(href)?.href
    if (href !== undefined && page && !found.has(page)) found.set(page, href)
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]
      if ('childNodes' in child) queue.push(child)
    }
  }
  return [...found.values()]
}

// The first webmention endpoint a Link header names. Linear on any input.
export function endpointFromLink(header: string | null, page: string): string | null {
  for (const link of (header ?? '').split('<').slice(1)) {
    const end = link.indexOf('>')
    if (end < 0) continue
    // Whole parameters, so that a quoted value cannot pose as one.
    for (const [, name, quoted, bare] of link.slice(end + 1).matchAll(/;\s*([^\s=;,"]+)\s*=\s*(?:"([^"]*)"|([^\s;,"]*))/g)) {
      if (name.toLowerCase() !== 'rel') continue
      if (!(quoted ?? bare).toLowerCase().split(/\s+/).includes('webmention')) break
      const href = link.slice(0, end)
      return URL.canParse(href, page) ? webUrl(new URL(href, page).href)?.href ?? null : null
    }
  }
  return null
}

const final = (status: number): boolean => status >= 400 && status < 500 && status !== 429
const answered = (who: 'page' | 'endpoint', status: number): string => `the ${who} answered with error ${status}`
// A refused address. Only a name that does not resolve may do so later.
const mayResolve = (why: string): boolean => why.endsWith('does not resolve')

export function createSender({ fetchFn = fetch, lookupFn, readPageEndpoint, deadlineMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  readPageEndpoint: typeof ReadPageEndpoint
  deadlineMs?: number
}): Notify {
  // Aborted on every way out, so an unread response does not keep its connection open.
  // The race also covers a DNS lookup, which has no signal.
  async function request<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const done = new AbortController()
    try {
      return await raceDeadline(work(done.signal), deadlineMs)
    } finally {
      done.abort()
    }
  }

  // The endpoint, the page to look for it in, or why there is neither.
  const askPage = (target: string) => request(async (signal): Promise<{ endpoint: string; url: string } | { html: string; url: string } | { result: SendResult }> => {
    const got = await fetchBounded(target, {
      fetchFn, lookupFn, signal, headers: { ...FETCH_HEADERS, accept: 'text/html, */*;q=0.5' },
      // Not a feed (as in fetch-page.ts), and removed feeds have nothing to do with this.
      isTombstoned: () => false, sourceId: 'webmention', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    })
    if (got.kind === 'failure') return { result: got.diagnostic.startsWith('blocked ') && !mayResolve(got.diagnostic) ? 'none' : { later: got.diagnostic } }
    if (got.kind !== 'response') return { result: { later: 'the page gave no answer' } }
    const { res, effectiveUrl: url } = got
    const endpoint = endpointFromLink(res.headers.get('link'), url)
    if (endpoint) return { endpoint, url }
    if (!res.ok) return { result: final(res.status) ? 'none' : { later: answered('page', res.status) } }
    if (!/^(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(res.headers.get('content-type') ?? '')) return { result: 'none' }
    const { body } = await readCappedBody(res)
    return body === null || body.length > MAX_CHARS ? { result: 'none' } : { html: body, url }
  })

  const post = (endpoint: string, source: string, target: string, allowed: () => boolean) => request(async (signal): Promise<SendResult> => {
    const guard = await checkFetchHop(endpoint, lookupFn)
    if (!guard.ok) {
      const why = `blocked ${guard.reason}`
      return mayResolve(why) ? { later: why } : { failed: why }
    }
    signal.throwIfAborted() // the lookup may outlast the deadline
    if (!allowed()) return 'stopped'
    const res = await fetchFn(endpoint, {
      method: 'POST', redirect: 'manual', signal,
      headers: { ...FETCH_HEADERS, accept: '*/*', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ source, target }).toString(),
    })
    if (res.ok) return 'sent'
    const why = answered('endpoint', res.status)
    return final(res.status) ? { failed: why } : { later: why }
  })

  return async (source, target, mayPost) => {
    try {
      const page = await askPage(target)
      if ('result' in page) return page.result
      const endpoint = 'endpoint' in page ? page.endpoint : await readPageEndpoint(page.html, page.url)
      // A short link can lead back here.
      if (!endpoint || siteOf(endpoint) === siteOf(source)) return 'none'
      return await post(endpoint, source, target, () => mayPost(page.url, endpoint))
    } catch (err) {
      if (unreadable(err)) return 'none' // the page, in the page thread
      return { later: err instanceof DeadlineError ? 'no answer in time' : err instanceof Error ? err.message : String(err) }
    }
  }
}
