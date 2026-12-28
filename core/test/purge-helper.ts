import type Database from 'better-sqlite3'
import type { AuditCategory } from '../src/domain/types.ts'
import { appendJournal } from '../src/logical/journal.ts'
import { removeSourceEvidence, writePurgeTombstone } from '../src/logical/tombstones.ts'

// Remove one source for good, with its block record: the storage half of
// "Delete, and also block" without the admin command around it.
export function purge(raw: InstanceType<typeof Database>, sourceId: string, opts: { category?: AuditCategory; now?: string } = {}): string {
  const now = opts.now ?? '2026-07-24T00:00:00.000Z'
  return raw.transaction(() => {
    const canonicalUrl = raw.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string
    const tombstoneId = writePurgeTombstone(raw, { sourceId, canonicalUrl, category: opts.category ?? 'abuse', note: null, actorId: 'admin-1', now })
    removeSourceEvidence(raw, { sourceId, now })
    appendJournal(raw, { kind: 'reset', changeMask: 'barrier' }, now)
    return tombstoneId
  })()
}
