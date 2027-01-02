// Who liked, reposted, quoted, bookmarked or mentioned a post: here and by feed or webmention, then on other networks. For its page
// and for a line in For you, where it is also who answered an event.
import type { LogicalStore } from '../logical/store.ts'
import type { Leave, Row, RowKind, Somebody } from '../logical/numbers.ts'
import type { NetworkStore } from '../networks/store.ts'
import type { FromNetworks } from '../networks/types.ts'

const ROW_KINDS = ['like', 'repost', 'quote', 'bookmark', 'mention'] as const
const PLACES: Somebody['from'][] = [null, 'web', 'mastodon', 'bluesky']
const MAX_IN_LINE = 20

function merge(found: Row[], there: FromNetworks | null): Row[] {
  const rows = new Map(found.map((r) => [r.kind, r]))
  for (const { network, kind, count, people } of there?.lines ?? []) {
    if (network === 'site') continue
    const as = kind === 'like' ? 'like' : 'repost', row = rows.get(as) ?? { kind: as, count: 0, people: [] }
    rows.set(as, { kind: as, count: row.count + count, people: [...row.people, ...people.map((p) => ({ name: p.name, from: network, handle: p.handle.startsWith('did:') ? null : `@${p.handle}`, site: null, url: p.profile, picture: p.picture }))] })
  }
  return ROW_KINDS.flatMap((kind) => rows.get(kind) ?? []).map((r) => ({ ...r, people: r.people.sort((a, b) => PLACES.indexOf(a.from) - PLACES.indexOf(b.from)) }))
}

// At most 20, and the newest among them, for the sentence names them.
function inLine(people: Somebody[], newest: string): Somebody[] {
  const first = people.slice(0, MAX_IN_LINE), named = people.find((p) => p.name === newest)
  return !named || first.includes(named) ? first : [...first.slice(0, MAX_IN_LINE - 1), named]
}

// newest: who came last. id: of their act, as acts-for-you.ts says it.
export interface Newest { id: string; name: string }

export function createRows({ store, networks }: { store: Pick<LogicalStore, 'rowsOf' | 'goersOf'>; networks?: Pick<NetworkStore, 'fromNetworks'> }) {
  return {
    // The same that is counted in /numbers.
    below(id: string, there: FromNetworks | null): Row[] {
      try {
        return merge(store.rowsOf(id), there).map((r) => ({ ...r, people: r.people.slice(0, 100) }))
      } catch (err) {
        console.error(err)
        return []
      }
    },
    // One kind, without `leave`.
    one(id: string, kind: RowKind, leave: Leave, newest: Newest): Row | null {
      const there = kind === 'like' || kind === 'repost' ? networks?.fromNetworks(id) ?? null : null
      const row = merge(store.rowsOf(id, { kind, leave, most: MAX_IN_LINE, newest: newest.id }), there).find((r) => r.kind === kind && r.people.length)
      return row ? { ...row, people: inLine(row.people, newest.name) } : null
    },
    // Who answered an event, without `leave`. said: how many go, perhaps or not.
    goers(id: string, leave: Leave, newest: Newest): { count: number; people: Somebody[]; said: { yes: number; maybe: number; no: number } } | null {
      const all = store.goersOf(id, leave), said = { yes: 0, maybe: 0, no: 0 }
      if (!all.length) return null
      for (const { answer } of all) said[answer === 'interested' ? 'maybe' : answer]++
      const people = all.map(({ name, site, url, picture, member }): Somebody => (member
        ? { name, from: null, handle: `@${member.handle}`, site: null, url, picture: member.avatar && `${url}/avatar.jpg?v=${member.avatar}` }
        : { name: name || site || '', from: 'web', handle: null, site, url, picture }))
      return { count: all.length, people: inLine(people, newest.name), said }
    },
  }
}
