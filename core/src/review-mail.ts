import type { Mailer } from './mail.ts'
import type { Repository } from './domain/repository.ts'
import type { SqlitePeople } from './storage/people-sqlite.ts'

const DAY_MS = 24 * 60 * 60_000
const LAST = 'review_mailed_at'

// Tells the admins that people are waiting, at most once a day for as long as someone
// is. It remembers only when it last wrote: a "done" flag would need every path that
// empties the list to clear it.
export async function mailReview(input: {
  people: Pick<SqlitePeople, 'countReview'>; settings: Pick<Repository, 'getSetting' | 'setSetting'>
  mailer: Mailer | null; adminEmails: ReadonlySet<string>; webOrigin: string; now: number
}): Promise<boolean> {
  const { mailer, adminEmails, settings, now } = input
  if (!mailer || adminEmails.size === 0) return false
  const waiting = input.people.countReview()
  if (waiting === 0 || now - Number((await settings.getSetting(LAST)) ?? 0) < DAY_MS) return false
  const text = `${waiting === 1 ? '1 person is' : `${waiting} people are`} waiting for approval: ${input.webOrigin}/admin/review`
  // ONE mail to all: sent one by one, a broken address would leave the time unsaved and
  // mail the others again every hour.
  await mailer.send([...adminEmails].join(', '), 'People are waiting for approval', text)
  await settings.setSetting(LAST, String(now))
  return true
}
