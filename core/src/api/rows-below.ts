// Who liked, reposted, quoted, bookmarked or mentioned a post: here and by feed or webmention, then on other networks. For its page
// and for a line in For you.
import type { LogicalStore } from '../logical/store.ts'
import type { Row, RowKind } from '../logical/numbers.ts'
import type { NetworkStore } from '../networks/store.ts'
import type { FromNetworks } from '../networks/types.ts'

const ROW_KINDS = ['like', 'repost', 'quote', 'bookmark', 'mention'] as const
const PLACES: Row['people'][number]['from'][] = [null, 'web', 'mastodon', 'bluesky']
const MAX_IN_LINE = 20

function merge(found: Row[], there: FromNetworks | null): Row[] {
  const rows = new Map(found.map((r) => [r.kind, r]))
  for (const { network, kind, count, people } of there?.lines ?? []) {
    if (network === 'site') continue
    const as = kind === 'like' ? 'like' : 'repost', row = rows.get(as) ?? { kind: as, count: 0, people: [] }
    rows.set(as, { kind: as, count: row.count + count, people: [...row.people, ...people.map((p) => ({ name: p.name, from: network, handle: p.handle.startsWith('did:') ? null : `@${p.handle}`, site: null, url: p.profile, picture: p.picture }))] })
  }
  return ROW_KINDS.flatMap((kind) => rows.get(kind) ?? []).map((r) => ({ ...r, people: r.people.sort((a, b) => PLACES.indexOf(a.from) - PLACES.indexOf(b.from)).slice(0, 100) }))
}

export function createRows({ store, networks }: { store: Pick<LogicalStore, 'rowsOf'>; networks?: Pick<NetworkStore, 'fromNetworks'> }) {
  return {
    // The same that is counted in /numbers.
    below(id: string, there: FromNetworks | null): Row[] {
      try {
        return merge(store.rowsOf(id), there)
      } catch (err) {
        console.error(err)
        return []
      }
    },
    // One kind, without the member `leave`. newest: kept among them, for the sentence names them.
    one(id: string, kind: RowKind, leave: string, newest: string): Row | null {
      const there = kind === 'like' || kind === 'repost' ? networks?.fromNetworks(id) ?? null : null
      const row = merge(store.rowsOf(id, { kind, leave, most: MAX_IN_LINE, newest }), there).find((r) => r.kind === kind && r.people.length)
      if (!row) return null
      const first = row.people.slice(0, MAX_IN_LINE), named = row.people.find((p) => p.name === newest)
      return { ...row, people: !named || first.includes(named) ? first : [...first.slice(0, MAX_IN_LINE - 1), named] }
    },
  }
}
