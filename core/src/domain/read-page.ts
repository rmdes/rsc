import type { AppPage } from '../apps/client.ts'
import type { SiteLinks } from '../webmentions/read.ts'
import { Worker } from 'node:worker_threads'
import type { Discovered } from './discovery.ts'
import type { PageProfile } from './hcard.ts'
import type { PageRead } from './page-card.ts'
import type { ReadResponse } from '../webmentions/store.ts'

// The microformats parser works in one go, in time that grows with the square of the
// page: 300 KB of links takes half a second, and pages come from strangers. So a page is
// read in a thread of its own that can be stopped, one at a time.
export const MAX_CHARS = 2 * 1024 * 1024
const LIMIT_MS = 5000

let last: Promise<unknown> = Promise.resolve()

export const readPage = (html: string, url: string, opts?: { limitMs?: number }): Promise<Discovered> => inLine('feed', html, url, opts)
export const readPageProfile = (html: string, url: string, opts?: { limitMs?: number }): Promise<PageProfile> => inLine('profile', html, url, opts)
// ponytail: webmention pages, reply lookups and link cards share the one page queue with feed
// discovery and profile import; up to four pages, three lookups and one link card wait at a time,
// so a member waits 40 s at worst (a lookup gives up after 20). A second queue if that is ever noticed.
export const readPageResponse = (html: string, url: string, post: string, { answers = null, ...opts }: { limitMs?: number; answers?: string | null } = {}): Promise<Omit<ReadResponse, 'site'> | null> => inLine('response', html, url, opts, { post, answers })
export const readPageEndpoint = (html: string, url: string, opts?: { limitMs?: number }): Promise<string | null> => inLine('endpoint', html, url, opts)
export const readPageCard = (html: string, url: string, opts?: { limitMs?: number }): Promise<PageRead> => inLine('card', html, url, opts)
export const readPageLogin = (html: string, url: string, opts?: { limitMs?: number }): Promise<SiteLinks> => inLine('login', html, url, opts)
export const readPageApp = (html: string, url: string, opts?: { limitMs?: number }): Promise<AppPage> => inLine('app', html, url, opts)

interface About { post: string; answers: string | null } // as in readResponse
type Job = 'feed' | 'profile' | 'response' | 'endpoint' | 'card' | 'login' | 'app'

// Whether it would end the same way again: too large, too slow, too deep or too much memory.
export const unreadable = (err: unknown): boolean =>
  err instanceof Error && (/too large|took too long|call stack size/.test(err.message) || (err as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY')

function inLine<T>(job: Job, html: string, url: string, { limitMs = LIMIT_MS }: { limitMs?: number } = {}, about?: About): Promise<T> {
  if (html.length > MAX_CHARS) return Promise.reject(new Error('web page too large to read'))
  const mine = last.then(() => inThread<T>(job, html, url, limitMs, about))
  last = mine.catch(() => {})
  return mine
}

async function inThread<T>(job: Job, html: string, url: string, limitMs: number, about?: About): Promise<T> {
  // No environment and no inherited flags: it reads a stranger's page and needs neither.
  const worker = new Worker(new URL('./page-worker.ts', import.meta.url), {
    workerData: { job, html, url, ...about }, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 192 },
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('web page took too long to read')), limitMs)
      worker.once('message', resolve)
      // A profile is read for a person, who gets a sentence and not the parser's message.
      const failed = (cause: Error): void => reject(job === 'profile' ? new Error('That page could not be read', { cause }) : cause)
      worker.once('error', failed)
      worker.once('exit', () => failed(new Error('web page could not be read')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
