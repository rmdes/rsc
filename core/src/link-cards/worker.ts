// Reads the pages that posts point to, one at a time (spec 2026-12-30-link-cards §2). A
// feed's author chooses the address, so every page may be slow, hostile or both.
import { setImmediate as breathe } from 'node:timers/promises'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import { isPlain, squarePicture } from '../cards/draw.ts'
import type { PhotoAnswer } from '../cards/photo.ts'
import type { PageAnswer } from '../domain/fetch-page.ts'
import { askOembed, knownOembed } from '../domain/page-lookup.ts'
import type { readPageCard } from '../domain/read-page.ts'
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

export function createLinkCardWorker({ store, publicUrl, itemOf, fetchPage, fetchJson, fetchPicture, readCard, now = () => new Date() }: {
  store: LinkCardStore
  publicUrl: string | null
  itemOf: (id: string) => LogicalItemDto | undefined // as an anonymous visitor sees it
  // Each of these must come to an end by itself: nothing here gives up waiting.
  fetchPage: (url: string) => Promise<PageAnswer>
  fetchJson: (url: string) => Promise<PageAnswer>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  readCard: typeof readPageCard
  now?: () => Date
}) {
  const clock = (): number => now().getTime()
  const feed = fixedWindow(DAY_MS, 50, clock), feeds = fixedWindow(DAY_MS, 400, clock)
  const member = fixedWindow(DAY_MS, 50, clock), members = fixedWindow(DAY_MS, 100, clock)
  const hosts = fixedWindow(HOUR_MS, 30, clock)
  const refused = fixedWindow(DAY_MS, 50, clock)
  const us = publicUrl === null ? null : siteOf(publicUrl)
  const later = (): string => new Date(clock() + LATER_MS).toISOString()
  let stopped = false
  let running: Promise<number> | null = null
  let timer: NodeJS.Timeout | undefined

  async function work(job: CardJob): Promise<void> {
    const drop = (): void => void store.finish(job, null)
    if (clock() - Date.parse(job.queuedAt) > DAY_MS) return drop()
    const item = itemOf(job.itemId)
    // Its feed may be approved yet; just after that, the shown copy is not chosen at once.
    if (!item || (!job.local && job.sourceId === null)) return store.putOff(job, later(), false)
    if (job.sourceId !== null && !store.feedOn(job.sourceId)) return drop()
    const pick = pickPage(item, publicUrl)
    if (!pick) return drop()
    // Its own share first: what is dropped must use up nobody else's.
    const [own, all, key] = job.local ? [member, members, job.authorId ?? ''] as const : [feed, feeds, job.sourceId ?? ''] as const
    if (!own.take(key)) return drop()
    if (!all.take()) {
      own.release(key)
      return drop()
    }
    // A copy takes a place too: its picture is stored again. Only the site's hour is not touched.
    // ponytail: a page that gave no card leaves no row, so the next post asks it again; and an
    // `own` row holds no title, nor a summary its own post already said, so each kind reads for
    // itself. The limits bound both.
    const had = store.recent(pick.kind, pick.asked, now().toISOString())
    if (had) return write(job, item, pick.kind, had)
    if (!hosts.take(countingHost(siteOf(pick.asked)))) {
      own.release(key)
      all.release()
      return store.putOff(job, new Date(hosts.endsAt()).toISOString(), false)
    }

    const video = knownOembed(pick.asked)
    const told = video ? await askOembed(fetchJson, video).catch(() => null) : null
    if (stopped) return // it waits for the next start
    if (told?.title) return write(job, item, pick.kind, { asked: pick.asked, url: pick.asked, title: told.title, summary: told.author?.name ?? null, picture: await drawn(told.picture), readAt: now().toISOString() }, false)

    const answer = await fetchPage(pick.asked)
    if (stopped) return
    if (answer.kind === 'unreachable') {
      if (job.attempts > 0) return drop()
      // Sites that refuse RSC would count twice, and take the day of those that do not.
      if (refused.take(key)) {
        own.release(key)
        all.release()
      }
      return store.putOff(job, later(), true)
    }
    const url = answer.kind === 'page' ? webUrl(answer.url)?.href : undefined
    if (answer.kind !== 'page' || !url || siteOf(url) === us) return drop()
    const page = await readCard(answer.html, url).catch(() => null)
    if (!page) return drop()

    let { title, picture } = page
    if (page.oembed && (!title || !picture)) {
      const said = await askOembed(fetchJson, page.oembed).catch(() => null)
      title ??= said?.title ?? null
      picture ??= said?.picture ?? null
    }
    // Some sites escape twice. Text only: it is never read as HTML.
    const plain = (s: string | null): string | null => (s && seen(decodeEntities(s))) || null
    write(job, item, pick.kind, { asked: pick.asked, url, title: plain(title), summary: plain(page.summary), picture: await drawn(picture), readAt: now().toISOString() })
  }

  async function drawn(address: string | null): Promise<Buffer | null> {
    const got = address ? await fetchPicture(address) : null
    return got && 'ok' in got && !(await isPlain(got.ok).catch(() => true)) ? squarePicture(got.ok).catch(() => null) : null
  }

  // A switch may have been thrown while the page was read. While the site is off, it waits.
  function write(job: CardJob, item: LogicalItemDto, kind: LinkKind, r: Omit<Result, 'kind'>, siteToo = true): void {
    if (!store.siteOn()) return
    const on = job.sourceId === null || store.feedOn(job.sourceId)
    // A slogan or a logo is the site's. Not asked of a video, whose channel is no slogan, nor of
    // what members link to.
    const own = <T extends string | Buffer>(what: T | null): T | null =>
      (what && siteToo && on && job.sourceId !== null && store.isOfSite(job.sourceId, r.url, what, r.readAt) ? null : what)
    const summary = own(r.summary), picture = own(r.picture)
    const said = on ? worthShowing(kind, item, { title: r.title, summary, picture: picture !== null, site: siteOf(r.url) }) : null
    store.finish(job, said && { ...r, ...said, picture, kind })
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
