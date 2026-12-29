import { fixedWindow } from '../fixed-window.ts'
import type { SqliteProfiles } from '../storage/profiles-sqlite.ts'
import type { createPageFetcher } from './fetch-page.ts'
import { samePage } from './same-page.ts'
import type { readPageProfile as ReadPageProfile } from './read-page.ts'

const PER_HOUR = 60
const PER_MEMBER = 20 // so that one member cannot use up the hour for everyone
const AGAIN_MS = 7 * 86_400_000

// A link is verified while the page behind it links back to the profile with rel="me".
// Build one per process: the hourly limit and the queue are its own.
export function createLinkChecker({ profiles, fetchPage, readPageProfile, publicUrl, now = () => new Date() }: {
  profiles: SqliteProfiles
  fetchPage: ReturnType<typeof createPageFetcher>
  readPageProfile: typeof ReadPageProfile
  publicUrl: string | null
  now?: () => Date
}) {
  const budget = fixedWindow(3_600_000, PER_HOUR)
  const shares = fixedWindow(3_600_000, PER_MEMBER)
  let last: Promise<unknown> = Promise.resolve()

  // 'no' is definite and takes the mark at once; 'unknown' keeps it for a while.
  async function linksBack(url: string, profile: string): Promise<'yes' | 'no' | 'unknown'> {
    const answer = await fetchPage(url)
    if (answer.kind === 'gone') return 'no'
    if (answer.kind !== 'page') return 'unknown'
    // A redirect elsewhere, even on the same host, may go wherever its address says, and
    // would lend its name to anyone. samePage takes http for https, so that is asked apart.
    // Only the final address is judged, not the hops: a chain that ends on the link's own
    // page gives us that page, and what it says is its owner's word however we got there.
    if (!samePage(url, answer.url) || (url.startsWith('https:') && !answer.url.startsWith('https:'))) return 'no'
    const { relMe } = await readPageProfile(answer.html, answer.url)
    return relMe.some((u) => samePage(u.toLowerCase(), profile)) ? 'yes' : 'no'
  }

  // False when nothing was asked: nothing to check any more, checked since `before`, or
  // the hour is used up.
  async function checkOne(userId: string, url: string, before?: string): Promise<boolean> {
    const link = profiles.linkToCheck(userId, url)
    if (!link || (before && link.checkedAt && link.checkedAt >= before)) return false
    if (!shares.take(userId)) return false
    if (!budget.take()) {
      shares.release(userId)
      return false
    }
    const { handle } = link
    const found = await linksBack(url, `${publicUrl}/u/${handle}`.toLowerCase()).catch(() => 'unknown' as const)
    // No await from here on: the answer is about this handle and no other.
    const at = now().toISOString()
    if (profiles.handleOf(userId) !== handle) {
      // The website still links to the old handle: nobody else may take it.
      if (found === 'yes') profiles.retire(handle, userId, at)
    } else if (found === 'yes') profiles.markVerified(userId, url, at)
    else profiles.markFailed(userId, url, at, found === 'no')
    return true
  }

  // One link at a time. A save waits for the link being read, not for a whole sweep.
  function inLine(userId: string, url: string, before?: string): Promise<boolean> {
    const mine = last.then(() => checkOne(userId, url, before)).catch((err) => {
      console.error('link check failed:', err instanceof Error ? err.message : err)
      return false
    })
    last = mine
    return mine
  }

  return {
    // Never rejects. What the hour has no room for stays unchecked, and the sweep takes it first.
    async check(userId: string, urls: string[]): Promise<void> {
      if (publicUrl === null) return
      for (const url of urls) await inLine(userId, url)
    },
    // Ends marks past their 30 days, then checks links not checked for a week; returns
    // how many were checked.
    async sweep(): Promise<number> {
      profiles.expireMarks(now().toISOString())
      if (publicUrl === null) return 0
      let checked = 0
      const before = new Date(now().getTime() - AGAIN_MS).toISOString()
      for (const { userId, url } of profiles.dueLinks(before, PER_HOUR)) {
        if (await inLine(userId, url, before)) checked++
      }
      return checked
    },
  }
}
