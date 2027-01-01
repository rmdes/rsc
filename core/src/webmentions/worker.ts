// The one loop over the webmention jobs. Read: fetch a stranger's page, have it read, store
// what it says. Expand: turn a changed post into notices. Send: deliver one.
import { setImmediate as breathe } from 'node:timers/promises'
import { renderMarkdown } from '@rsc/render/src/render.ts'
import type { PageAnswer } from '../domain/fetch-page.ts'
import { unreadable, type readPageResponse as ReadPageResponse } from '../domain/read-page.ts'
import { fixedWindow } from '../fixed-window.ts'
import { countingHost, isAddress, siteOf, webUrl } from './rules.ts'
import { linksIn, type Notify } from './send.ts'
import type { Job, WebmentionStore } from './store.ts'

const AT_ONCE = 4
// So that slow receivers leave room for reading, and a flood of pages leaves some for sending.
// ponytail: one slow host can hold both, at most 60 times an hour; one at a time for each
// host, chosen in the query, if other hosts are seen to wait.
const SENDING_AT_ONCE = 2
const MAX_TARGETS = 20
const HOUR_MS = 3_600_000
const PER_HOST = 60
const EVERY_MS = 15_000
const WAITS_FOR_SITE = 2 // tries, over an hour and a quarter: an event does not wait for a day

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function createWebmentionWorker({ store, publicUrl, fetchPage, readPageResponse, notify, now = () => new Date() }: {
  store: WebmentionStore
  publicUrl: string
  fetchPage: (url: string) => Promise<PageAnswer>
  readPageResponse: typeof ReadPageResponse
  notify: Notify
  now?: () => Date
}) {
  const ownSite = siteOf(publicUrl)
  const busy = new Map<number, { kind: Job['kind']; done: Promise<void> }>() // by job id
  const hosts = fixedWindow(HOUR_MS, PER_HOST, () => now().getTime())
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
    if (!page || site === ownSite || isAddress(site) || (post && store.blocksSite(post.ownerId, site))) {
      // Nothing to read there. If the address moved there, what it said before is gone; if
      // it did not move (its site was blocked meanwhile), the block has dealt with it.
      return page?.href === job.url || removed(job)
    }
    let read
    try {
      read = await readPageResponse(answer.html, page.href, `${publicUrl}/post/${job.postId}`, { answers: store.outgoing(job.postId)?.replyAddress })
    } catch (err) {
      if (unreadable(err)) return true
      throw err
    }
    if (!read) return removed(job)
    if (read.kind === 'mention' && store.tellsOfItself(job.postId, page.href, at())) return true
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

  // Whom the post tells now. The store adds those it told before.
  async function expand(job: Job): Promise<void> {
    const post = store.outgoing(job.postId)
    if (post) {
      const { authorId, content } = post
      const about = post.replyAddress ?? post.about, page = webUrl(about)?.href
      const links = content === null ? [] : linksIn(renderMarkdown(content)).filter((t) => webUrl(t)?.href !== page)
      const targets: string[] = []
      // With its #, exactly as the page of the post names it in u-in-reply-to or u-like-of.
      for (const t of [...(page ? [about!] : []), ...links]) {
        if (targets.length < MAX_TARGETS && siteOf(t) !== ownSite && !store.blocksTarget(authorId, t)) targets.push(t)
      }
      // ponytail: all of them, however many; each was let in by the author, and one site gets at most PER_HOST in an hour.
      targets.push(...store.answersTo(job.postId).filter((t) => !targets.includes(t) && siteOf(t) !== ownSite && !store.blocksTarget(authorId, t)))
      store.expand(job.postId, targets, at())
    }
    store.finishJob(job)
    await breathe() // thousands may be due in a row, as after an account is deleted
  }

  // What the author's own website says there: the answer, that it says none, or null while that cannot be known. Many
  // websites build their pages minutes later, and some take an answer and never show it.
  async function answerThere(page: string | null, target: string): Promise<string | null> {
    const got = page ? await fetchPage(page) : null
    if (got?.kind === 'gone' || got?.kind === 'unreachable') return null
    if (got?.kind !== 'page') return 'none'
    const read = await readPageResponse(got.html, got.url, target).catch(() => null)
    return read?.answer ?? 'none'
  }

  async function send(job: Job): Promise<void> {
    // Read afresh each time: much can happen while a page is fetched. A deletion reaches
    // whoever was told, also when blocked since, and nobody else.
    const telling = (page: string): ReturnType<typeof store.outgoing> => {
      const post = store.outgoing(job.postId)
      const refused = post?.content == null ? !job.told : store.blocksTarget(post.authorId, job.url) || store.blocksTarget(post.authorId, page)
      return refused ? undefined : post
    }
    const post = telling(job.url)
    if (!post) {
      store.finishJob(job)
      return breathe()
    }

    // Whoever was told already is told of changes from here too, and so is who answered this event here: that
    // site knows nothing of it.
    const there = post.content === null || job.told || store.answersTo(job.postId).includes(job.url) ? null : store.onOwnSite(job.postId)
    if (there?.state === 'waiting') {
      store.postpone(job, new Date(now().getTime() + 60_000).toISOString())
      return breathe()
    }
    if (there) {
      // An RSVP is told from here unless the page there says it too: an event page finds the answer only on the page.
      const said = post.answer ? await answerThere(there.page, job.url) : post.answer
      if (said === post.answer) {
        store.finishJob(job)
        return breathe()
      }
      // An older answer, or no page yet.
      if (said !== 'none' && job.attempts < WAITS_FOR_SITE) return store.retryJob(job, 'the page on the own website is not there yet', at())
    }

    const host = countingHost(siteOf(job.url))
    let until = hosts.take(host) ? undefined : new Date(hosts.endsAt()).toISOString()
    const result = until ? 'stopped' : await notify(post.source, job.url, (page, endpoint) => {
      if (!telling(page)) return false
      // Pages of many sites may name the same endpoint.
      const receiver = countingHost(siteOf(endpoint))
      if (receiver !== host && !hosts.take(receiver)) {
        until = new Date(hosts.endsAt()).toISOString()
        return false
      }
      return store.markTold(job)
    })
    if (until) {
      store.postpone(job, until)
      await breathe() // thousands may have to be put off in a row
    } else if (typeof result === 'string') store.finishJob(job)
    else if ('failed' in result) store.failJob(job, result.failed)
    else store.retryJob(job, result.later, at())
  }

  // Authors take turns. Forgotten once nothing is due.
  const turns = new Map<string, number>()
  let turn = 0
  function nextSend(running: ReadonlySet<number>): Job | undefined {
    const [first, ...others] = store.firstSends(at(), running)
    if (!first) return void (running.size || turns.clear())
    const last = (j: typeof first): number => turns.get(j.author) ?? 0
    const next = others.reduce((a, b) => (last(b) < last(a) ? b : a), first)
    turns.set(next.author, ++turn)
    return next
  }

  const work = { read, expand, send }

  // Never rejects. False when the job could not even be put off: asking again at once
  // would fetch the same page for ever.
  async function run(job: Job): Promise<boolean> {
    try {
      await work[job.kind](job)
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
      const running = new Set(busy.keys())
      const free = AT_ONCE - busy.size
      const sending = [...busy.values()].filter((j) => j.kind !== 'read').length
      // While the site is off, what is to be sent stays due.
      const room = store.siteOn() ? Math.min(free, SENDING_AT_ONCE - sending) : 0
      due = store.dueJobs(at(), room, running, ['expand'])
      for (let job; due.length < room && (job = nextSend(new Set([...running, ...due.map((j) => j.id)])));) due.push(job)
      due.push(...store.dueJobs(at(), free - due.length, running, ['read']))
    } catch (err) {
      console.error('webmention jobs not read:', message(err))
      return []
    }
    return due.map((job) => {
      const done = run(job).then((ok) => {
        busy.delete(job.id)
        if (ok && timer) fill()
      })
      busy.set(job.id, { kind: job.kind, done })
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
      await Promise.all([...busy.values()].map((j) => j.done))
    },
  }
}
