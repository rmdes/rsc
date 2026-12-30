// Reads the pages that posts point to, one at a time (spec 2026-12-30-link-cards §2). A
// feed's author chooses the address, so every page may be slow, hostile or both.
import { setImmediate as breathe } from 'node:timers/promises'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import type { PageAnswer } from '../domain/fetch-page.ts'
import { askOembed, knownOembed } from '../domain/page-lookup.ts'
import type { readPageCard } from '../domain/read-page.ts'
import type { PageAct } from '../domain/page-card.ts'
import { seen } from '../domain/profile.ts'
import { fixedWindow } from '../fixed-window.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { countingHost, siteOf, webUrl } from '../webmentions/rules.ts'
import { pickPage, worthShowing, type LinkKind } from './pick.ts'
import type { CardJob, LinkCardStore, Result } from './store.ts'

const EVERY_MS = 15_000
const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS
const LATER_MS = 10 * 60_000

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// The visitor's browser loads it from its own site, as the pictures inside posts; a page over
// https loads no other.
const secure = (address: string | null): string | null => address?.replace(/^http:/, 'https:') ?? null

type Read = Omit<Result, 'kind' | 'asked' | 'does'> & { act: PageAct | null }
// null: it says nothing. 'away': it may answer later.
export type ReadLink = (asked: string) => Promise<Read | 'away' | null>

const nothing = (url: string, now: () => Date): Read => ({ url, title: null, summary: null, picture: null, whole: false, act: null, readAt: now().toISOString() })

export interface LinkReaderDeps {
  publicUrl: string | null
  // Each of these must come to an end by itself: nothing here gives up waiting.
  fetchPage: (url: string) => Promise<PageAnswer>
  fetchJson: (url: string) => Promise<PageAnswer>
  readCard: typeof readPageCard
  now?: () => Date
}

// What a page says of itself: for link cards and for the cards of copies on other networks.
export function createLinkReader({ publicUrl, fetchPage, fetchJson, readCard, now = () => new Date(), stopped = () => false }: LinkReaderDeps & { stopped?: () => boolean }): ReadLink {
  const us = publicUrl === null ? null : siteOf(publicUrl)
  return async (asked) => {
    const video = knownOembed(asked)
    const told = video ? await askOembed(fetchJson, video).catch(() => null) : null
    if (told?.title) return { ...nothing(asked, now), title: told.title, summary: told.author?.name ?? null, picture: secure(told.picture) }

    if (stopped()) return null
    const answer = await fetchPage(asked)
    if (answer.kind === 'unreachable') return 'away'
    if (stopped()) return null
    const url = answer.kind === 'page' ? webUrl(answer.url)?.href : undefined
    if (answer.kind !== 'page' || !url || siteOf(url) === us) return null
    const page = await readCard(answer.html, url).catch(() => null)
    if (!page) return null

    let { title } = page, picture = page.shared?.image ?? page.picture
    if (page.oembed && (!title || !picture)) {
      const said = await askOembed(fetchJson, page.oembed).catch(() => null)
      title ??= said?.title ?? null
      picture ??= said?.picture ?? null
    }
    // Some sites escape twice. Text only: it is never read as HTML.
    const plain = (s: string | null): string | null => (s && seen(decodeEntities(s))) || null
    return { url, title: plain(title), summary: plain(page.summary), picture: secure(picture), whole: page.shared?.whole ?? false, act: page.act, readAt: now().toISOString() }
  }
}

export function createLinkCardWorker({ store, itemOf, ...pages }: LinkReaderDeps & {
  store: LinkCardStore
  itemOf: (id: string) => LogicalItemDto | undefined // as an anonymous visitor sees it
}) {
  const { publicUrl, now = () => new Date() } = pages
  const clock = (): number => now().getTime()
  const hosts = fixedWindow(HOUR_MS, 60, clock)
  const us = publicUrl === null ? null : siteOf(publicUrl)
  const later = (): string => new Date(clock() + LATER_MS).toISOString()
  let stopped = false
  let running: Promise<number> | null = null
  let timer: NodeJS.Timeout | undefined
  const read = createLinkReader({ ...pages, stopped: () => stopped })

  async function work(job: CardJob): Promise<void> {
    const drop = (): void => void store.finish(job, null)
    if (clock() - Date.parse(job.queuedAt) > DAY_MS) return drop()
    const item = itemOf(job.itemId)
    // Its feed may be approved yet; just after that, the shown copy is not chosen at once.
    if (!item || (!job.local && job.sourceId === null)) return store.putOff(job, later(), false)
    if (job.sourceId !== null && !store.feedOn(job.sourceId)) return drop()
    const pick = pickPage(item, publicUrl)
    if (!pick) return drop()
    const had = store.recent(pick.kind, pick.asked, now().toISOString())
    if (had) return write(job, pick.kind, had)
    if (!hosts.take(countingHost(siteOf(pick.asked)))) return store.putOff(job, new Date(hosts.endsAt()).toISOString(), false)

    const page = await read(pick.asked)
    if (stopped) return // it waits for the next start
    if (page === 'away') return job.attempts > 0 ? drop() : store.putOff(job, later(), true)
    if (!page) return drop()
    const { act, ...card } = page
    // What the post does with another page is what it is about: that page is shown. An answer
    // whose feed says so already shows it above the text.
    const theirs = !job.local && pick.asked === webUrl(item.permalink)?.href
    if (!theirs || !act || (act.does === 'reply' && (item.inReplyToRef || item.parentLogicalItemId))) return write(job, pick.kind, { ...card, asked: pick.asked })

    const target = webUrl(act.url)!.href
    if (siteOf(target) !== us && !hosts.take(countingHost(siteOf(target)))) return store.putOff(job, new Date(hosts.endsAt()).toISOString(), false)
    // Of a post here only the address: its words must go when it is hidden or deleted.
    const about = siteOf(target) === us ? null : await read(target)
    if (stopped) return
    if (about === 'away' && job.attempts === 0) return store.putOff(job, later(), true)
    const { act: _its, ...shown } = about && about !== 'away' ? about : { ...nothing(target, now), act: null }
    write(job, 'link', { ...shown, title: shown.title ?? (shown.summary ? null : addressOf(target)), asked: pick.asked, does: act.does })
  }

  const addressOf = (url: string): string => decodeURI(url).replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '')

  // A switch may have been thrown while the page was read. While the site is off, it waits.
  function write(job: CardJob, kind: LinkKind, r: Omit<Result, 'kind'>): void {
    if (!store.siteOn()) return
    const on = job.sourceId === null || store.feedOn(job.sourceId)
    const said = on ? worthShowing(kind, { title: r.title, summary: r.summary, picture: r.picture !== null }) : null
    store.finish(job, said && { ...r, ...said, kind })
  }

  // Never rejects. At shutdown the database may be closed under it.
  async function run(): Promise<number> {
    let done = 0
    try {
      while (!stopped && store.siteOn()) {
        const job = store.next(now().toISOString())
        if (!job) break
        try {
          await work(job)
        } catch (err) {
          if (stopped) break
          console.error('link card failed:', message(err))
          if (job.attempts > 0) store.finish(job, null)
          else store.putOff(job, later(), true)
        }
        done++
        await breathe() // hundreds may be dropped or put off in a row
      }
    } catch (err) {
      if (!stopped) console.error('link cards not read:', message(err))
    }
    return done
  }

  // Everything due, one after the other; a second call waits for the first.
  const runDue = (): Promise<number> => (running ??= run().finally(() => { running = null }))
  return {
    runDue,
    start(): void {
      timer = setInterval(() => void runDue(), EVERY_MS)
    },
    async stop(): Promise<void> {
      stopped = true
      clearInterval(timer)
      await running
    },
  }
}
