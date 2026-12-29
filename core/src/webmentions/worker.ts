// The one loop over the webmention jobs: fetch a stranger's page, have it read, store what
// it says. Sending joins it later.
import type { PageAnswer } from '../domain/fetch-page.ts'
import type { readPageResponse as ReadPageResponse } from '../domain/read-page.ts'
import { siteOf, webUrl } from './rules.ts'
import type { Job, WebmentionStore } from './store.ts'

const AT_ONCE = 4
const EVERY_MS = 15_000

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function createWebmentionWorker({ store, publicUrl, fetchPage, readPageResponse, now = () => new Date() }: {
  store: WebmentionStore
  publicUrl: string
  fetchPage: (url: string) => Promise<PageAnswer>
  readPageResponse: typeof ReadPageResponse
  now?: () => Date
}) {
  const ownSite = siteOf(publicUrl)
  const busy = new Map<number, Promise<void>>() // by job id
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  const at = (): string => now().toISOString()

  // False: the response should now be read from another page, and that one found no room.
  function removed({ postId, url }: Job): boolean {
    const page = store.removed({ postId, source: url })
    return page === null || store.queueRead({ postId, source: page, now: at() }) === 'queued'
  }

  async function take(job: Job, answer: Extract<PageAnswer, { kind: 'page' }>): Promise<boolean> {
    const page = webUrl(answer.url)
    const site = page ? siteOf(page.href) : ''
    const post = store.acceptingPost(job.postId)
    if (!page || site === ownSite || (post && store.blocksSite(post.ownerId, site))) {
      // Nothing to read there. If the address moved there, what it said before is gone; if
      // it did not move (its site was blocked meanwhile), the block has dealt with it.
      return page?.href === job.url || removed(job)
    }
    let read
    try {
      read = await readPageResponse(answer.html, page.href, `${publicUrl}/post/${job.postId}`)
    } catch (err) {
      // It would be so again. Anything else may pass.
      if (/too large|took too long/.test(message(err)) || (err as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY') return true
      throw err
    }
    if (!read) return removed(job)
    store.apply({ postId: job.postId, source: job.url, read: { ...read, site }, now: at() })
    return true
  }

  // Not once the post is gone, unless there is a response to keep up to date, or once the
  // site has been blocked.
  function worthRetrying({ postId, url }: Job): boolean {
    const post = store.acceptingPost(postId)
    return (post !== undefined || store.hasResponse(postId, url)) && !store.blocksSite(post?.ownerId ?? '', siteOf(url))
  }

  async function read(job: Job): Promise<void> {
    const answer = await fetchPage(job.url)
    if (answer.kind === 'unreachable') {
      if (worthRetrying(job)) store.retryJob(job, answer.why, at())
      else store.finishJob(job)
      return
    }
    const settled = answer.kind === 'gone' ? removed(job) : answer.kind !== 'page' || await take(job, answer)
    if (settled) store.finishJob(job)
    else store.retryJob(job, 'too many pages wait to be read', at())
  }

  // Never rejects. False when the job could not even be put off: asking again at once
  // would fetch the same page for ever.
  async function run(job: Job): Promise<boolean> {
    try {
      await read(job)
    } catch (err) {
      console.error('webmention job failed:', message(err))
      try {
        store.retryJob(job, message(err), at())
      } catch {
        return false
      }
    }
    return true
  }

  // Starts due jobs until four are running.
  function fill(): Promise<void>[] {
    if (stopped) return []
    let due: Job[]
    try {
      due = store.dueJobs(at(), AT_ONCE - busy.size, new Set(busy.keys()))
    } catch (err) {
      console.error('webmention jobs not read:', message(err))
      return []
    }
    return due.map((job) => {
      const done = run(job).then((ok) => {
        busy.delete(job.id)
        if (ok && timer) fill()
      })
      busy.set(job.id, done)
      return done
    })
  }

  return {
    // One pass; also how a new job wakes the worker.
    async runDue(): Promise<number> {
      const started = fill()
      await Promise.all(started)
      return started.length
    },
    start(): void {
      timer = setInterval(fill, EVERY_MS)
      fill()
    },
    async stop(): Promise<void> {
      stopped = true
      clearInterval(timer)
      await Promise.all(busy.values())
    },
  }
}
