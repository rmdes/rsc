import { fixedWindow } from '../fixed-window.ts'
import type { SqliteProfiles } from '../storage/profiles-sqlite.ts'
import type { createPageFetcher } from './fetch-page.ts'
import { samePage } from './hcard.ts'
import type { readPageProfile as ReadPageProfile } from './read-page.ts'

const PER_HOUR = 60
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
  let last: Promise<unknown> = Promise.resolve()

  // 'no' is definite and takes the mark at once; 'unknown' keeps it for a while.
  async function linksBack(url: string, profile: string): Promise<'yes' | 'no' | 'unknown'> {
    const answer = await fetchPage(url)
    if (answer.kind === 'gone') return 'no'
    if (answer.kind !== 'page') return 'unknown'
    // A redirect elsewhere, even on the same host, may go wherever its address says, and
    // would lend its name to anyone. samePage takes http for https, so that is asked apart.
    if (!samePage(url, answer.url) || (url.startsWith('https:') && !answer.url.startsWith('https:'))) return 'no'
    const { relMe } = await readPageProfile(answer.html, answer.url)
    return relMe.some((u) => samePage(u.toLowerCase(), profile)) ? 'yes' : 'no'
  }

  // False when nothing was asked: no such account, or the hour is used up.
  async function checkOne(userId: string, url: string): Promise<boolean> {
    const handle = profiles.handleOf(userId)
    if (handle === undefined || !budget.take()) return false
    const found = await linksBack(url, `${publicUrl}/u/${handle}`.toLowerCase()).catch(() => 'unknown' as const)
    // No await from here on: the answer is about this handle and no other.
    if (profiles.handleOf(userId) !== handle) return true
    const at = now().toISOString()
    if (found === 'yes') profiles.markVerified(userId, url, at)
    else profiles.markFailed(userId, url, at, found === 'no')
    return true
  }

  // One link at a time. A save waits for the link being read, not for a whole sweep.
  function inLine(userId: string, url: string): Promise<boolean> {
    const mine = last.then(() => checkOne(userId, url)).catch((err) => {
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
    // Links not checked for a week; returns how many were checked.
    async sweep(): Promise<number> {
      if (publicUrl === null) return 0
      let checked = 0
      for (const { userId, url } of profiles.dueLinks(new Date(now().getTime() - AGAIN_MS).toISOString(), PER_HOUR)) {
        if (await inLine(userId, url)) checked++
      }
      return checked
    },
  }
}
