import type { Repository, AccountDeleter } from './domain/repository.ts'
import type { Config } from './config.ts'

// For hourly work that can take longer than its turn: a run still going is left alone.
export function onlyOne(name: string, work: () => Promise<unknown>): () => Promise<void> {
  let running = false
  return async () => {
    if (running) return
    running = true
    try {
      await work()
    } catch (err) {
      console.error(`${name} failed:`, err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
}

// Runs on server.ts's hourly sweepTimer (V4 Task 11 GAP 1): the retired v1 poll
// cycle (domain/push-in.ts, now deleted) was the ONLY caller of
// purgeExpiredSubscriptions — it deletes from the OUTBOUND `subscriptions`
// table (peers who follow OUR feeds via WebSub/rssCloud). The v2 scheduler
// purges a DIFFERENT table (push_subscriptions_v2, inbound leases) — see
// logical/scheduler.ts — so this call has no v2 equivalent and must be wired
// in explicitly, or the outbound table grows unbounded forever.
export async function sweepHousekeeping(
  repo: Pick<Repository, 'sweepAnonymousUsers' | 'sweepUnverifiedUsers' | 'sweepDeadSources' | 'purgeExpiredSubscriptions'>,
  config: Config,
  logical?: AccountDeleter,
  webmentions?: { sweep(now: string): number },
  pageCards?: { sweep(now: string): number },
  linkCards?: { sweep(now: string): number },
): Promise<{ anonSwept: number; unverifiedSwept: number; deadSourcesSwept: number }> {
  const { swept } = repo.sweepAnonymousUsers(config.anonTtlDays, logical)
  // F-3: anonymous first, so a row that is both (guests are emailVerified = 0)
  // is claimed by the sweep that owns it and counted once.
  const { swept: unverifiedSwept } = repo.sweepUnverifiedUsers(config.unverifiedTtlDays, logical)
  // AFTER the user sweeps: sweeping a guest deletes its posts, which is what
  // strands its per-user-feed source in the first place. Running dead sources
  // last lets the same pass clean up what the sweep above just orphaned.
  const { swept: deadSourcesSwept } = repo.sweepDeadSources()
  const now = new Date().toISOString()
  await repo.purgeExpiredSubscriptions(now)
  webmentions?.sweep(now)
  pageCards?.sweep(now)
  linkCards?.sweep(now)
  return { anonSwept: swept, unverifiedSwept, deadSourcesSwept }
}
