import { Worker } from 'node:worker_threads'
import type { Discovered } from './discovery.ts'

// The microformats parser works in one go, in time that grows with the square of the
// page: 300 KB of links takes half a second, and pages come from strangers. So a page is
// read in a thread of its own that can be stopped, one at a time.
const MAX_CHARS = 2 * 1024 * 1024
const LIMIT_MS = 5000

let last: Promise<unknown> = Promise.resolve()

export function readPage(html: string, url: string, { limitMs = LIMIT_MS }: { limitMs?: number } = {}): Promise<Discovered> {
  if (html.length > MAX_CHARS) return Promise.reject(new Error('web page too large to read'))
  const mine = last.then(() => inThread(html, url, limitMs))
  last = mine.catch(() => {})
  return mine
}

async function inThread(html: string, url: string, limitMs: number): Promise<Discovered> {
  // No environment and no inherited flags: it reads a stranger's page and needs neither.
  const worker = new Worker(new URL('./page-worker.ts', import.meta.url), {
    workerData: { html, url }, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 192 },
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<Discovered>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('web page took too long to read')), limitMs)
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('web page could not be read')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
