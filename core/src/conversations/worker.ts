// Reads, one after the other, the conversations that connected sites say have changed.
import { setImmediate as breathe } from 'node:timers/promises'
import { fixedWindow } from '../fixed-window.ts'
import type { PageAnswer } from '../domain/fetch-page.ts'
import { countingHost, siteOf } from '../webmentions/rules.ts'
import { readConversation } from './read.ts'
import type { ConversationJob, ConversationStore } from './store.ts'

const EVERY_MS = 15_000, HOUR_MS = 3_600_000
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function createConversationWorker({ store, fetchFeed, now = () => new Date() }: { store: ConversationStore; fetchFeed: (url: string) => Promise<PageAnswer>; now?: () => Date }) {
  const hosts = fixedWindow(HOUR_MS, 60, () => now().getTime()) // as for the pages of link cards
  let stopped = false, running: Promise<number> | null = null, timer: NodeJS.Timeout | undefined

  async function work(job: ConversationJob): Promise<void> {
    const at = now().toISOString(), what = job.version ? store.standing(job) : 'forget' // '': there are none any more
    if (what === 'forget') return store.forget(job.address)
    if (what === 'later') return store.putOff(job, at)
    if (!hosts.take(countingHost(siteOf(job.feedUrl)))) return store.putOffSite(job, at, new Date(hosts.endsAt()).toISOString())
    const got = await fetchFeed(`${job.feedUrl}?deep=1`)
    if (stopped) return // it waits for the next start
    // Gone with its post. Another site's answer says nothing of this one's conversation.
    if (got.kind === 'gone') return store.forget(job.address)
    if (got.kind !== 'page' || new URL(got.url).origin !== new URL(job.feedUrl).origin) return store.putOff(job, at)
    store.save(job, readConversation(got.html, job.address), at)
  }

  // Never rejects. At shutdown the database may be closed under it.
  async function run(): Promise<number> {
    let done = 0
    try {
      for (let job = store.next(now().toISOString()); job && !stopped; job = store.next(now().toISOString()), done++) {
        try {
          await work(job)
        } catch (err) {
          if (stopped) break
          console.error('conversation not read:', message(err))
          store.putOff(job, now().toISOString())
        }
        await breathe() // hundreds may be put off in a row
      }
    } catch (err) {
      if (!stopped) console.error('conversations failed:', message(err))
    }
    return done
  }
  const runDue = (): Promise<number> => (running ??= run().finally(() => (running = null)))

  return {
    runDue,
    start(): void {
      timer = setInterval(() => void runDue(), EVERY_MS)
      timer.unref()
    },
    async stop(): Promise<void> {
      stopped = true
      clearInterval(timer)
      await running
    },
  }
}
