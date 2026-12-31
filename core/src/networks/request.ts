import { readCappedBytes } from '../logical/acquisition.ts'
import { withDeadline } from '../domain/fetch-page.ts'
import { checkFetchHop, type LookupFn } from '../domain/push-guard.ts'
import { USER_AGENT } from '../domain/user-agent.ts'

// The one way to the networks: https, no private address, no redirect followed (it would carry
// the key along), a deadline and a size limit.

export interface RequestDeps { fetchFn?: typeof fetch; lookupFn?: LookupFn; deadlineMs?: number }

// No answer came. `sent` is false only if the other side surely got nothing. Never the original
// error: it can hold the request with its key.
export class RequestError extends Error {
  sent: boolean
  constructor(sent: boolean) {
    super(sent ? 'no usable answer from the network' : 'the network could not be reached')
    this.sent = sent
  }
}

// What fetch says when there was no connection yet. Anything else may have come after sending.
const NOT_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
const NO_BODY = new Set([204, 205, 304])

// Has the shape of `fetch`, for a package that takes one. A redirect comes back as it is, or
// throws where the caller asked for that; every failure is a RequestError.
export function createSafeFetch({ fetchFn = fetch, lookupFn, deadlineMs = 10_000 }: RequestDeps = {}): typeof fetch {
  return async (input, init) => {
    let sent = false
    try {
      const request = new Request(input, init)
      return await withDeadline(deadlineMs, async (deadline) => {
        const signal = AbortSignal.any([deadline, request.signal])
        const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined
        if (new URL(request.url).protocol !== 'https:' || !(await checkFetchHop(request.url, lookupFn)).ok) throw new RequestError(false)
        signal.throwIfAborted() // the lookup may outlast the deadline
        const headers = new Headers(request.headers)
        if (!headers.has('user-agent')) headers.set('user-agent', USER_AGENT)
        sent = true
        const res = await fetchFn(request.url, { method: request.method, headers, body, redirect: 'manual', signal })
        if (request.redirect === 'error' && res.status >= 300 && res.status < 400) throw new RequestError(true)
        const bytes = await readCappedBytes(res)
        if (bytes === null) throw new RequestError(true)
        return new Response(NO_BODY.has(res.status) ? null : new Uint8Array(bytes), { status: res.status, statusText: res.statusText, headers: res.headers })
      })
    } catch (err) {
      if (err instanceof RequestError) throw err
      const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code
      throw new RequestError(sent && !NOT_CONNECTED.has(code as string))
    }
  }
}

export interface Ask { method?: string; key?: string; headers?: Record<string, string>; json?: unknown; form?: FormData | URLSearchParams }
// `body` is null where the answer is not JSON. location: as a whole address.
export interface Answer { status: number; body: unknown; location?: string | null }

export function createAsk(deps: RequestDeps = {}): (url: string, ask?: Ask) => Promise<Answer> {
  const safeFetch = createSafeFetch(deps)
  return async (url, { method = 'GET', key, headers, json, form } = {}) => {
    const res = await safeFetch(url, {
      method,
      headers: {
        accept: 'application/json', ...headers,
        ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: json === undefined ? form : JSON.stringify(json),
    })
    const at = res.headers.get('location')
    return { status: res.status, body: await res.json().catch(() => null), ...(at !== null && { location: URL.canParse(at, url) ? new URL(at, url).href : null }) }
  }
}
