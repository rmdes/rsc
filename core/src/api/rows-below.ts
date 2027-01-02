// Who liked, reposted, quoted, bookmarked or mentioned a post: here and by feed or webmention, then on other networks. For its page
// and for a line in For you, where it is also who answered an event.
import type { LogicalStore } from '../logical/store.ts'
import type { Leave, Row, RowKind, Somebody, Told } from '../logical/numbers.ts'
import type { NetworkStore } from '../networks/store.ts'
import type { FromNetworks } from '../networks/types.ts'

const ROW_KINDS = ['like', 'repost', 'quote', 'bookmark', 'mention'] as const
const PLACES: Somebody['from'][] = [null, 'web', 'mastodon', 'bluesky']
const MAX_IN_LINE = 20

type ToldRow = Row & { people: Told[] }

function merge(found: ToldRow[], there: FromNetworks | null): ToldRow[] {
  const rows = new Map(found.map((r) => [r.kind, r]))
  for (const { network, kind, count, people } of there?.lines ?? []) {
    if (network === 'site') continue
    const as = kind === 'like' ? 'like' : 'repost', row = rows.get(as) ?? { kind: as, count: 0, people: [] }
    rows.set(as, { kind: as, count: row.count + count, people: [...row.people, ...people.map((p) => ({ name: p.name, from: network, handle: p.handle.startsWith('did:') ? null : `@${p.handle}`, site: null, url: p.profile, picture: p.picture, ids: [p.key] }))] })
  }
  return ROW_KINDS.flatMap((kind) => rows.get(kind) ?? []).map((r) => ({ ...r, people: r.people.sort((a, b) => PLACES.indexOf(a.from) - PLACES.indexOf(b.from)) }))
}

const plain = ({ ids: _, ...p }: Told): Somebody => p

// At most 20, and among them whoever did the act `newest`, whom the sentence names.
function inLine(people: Told[], newest: string): { newest: string; people: Somebody[] } {
  const at = people.findIndex((p) => p.ids?.includes(newest)), first = people.slice(0, MAX_IN_LINE)
  return { newest: (people[at] ?? people[0]).name, people: (at < MAX_IN_LINE ? first : [...first.slice(0, -1), people[at]]).map(plain) }
}

// newest: the id of the act that came last. Back comes the name.
type Line = { count: number; newest: string; people: Somebody[] }

export function createRows({ store, networks }: { store: Pick<LogicalStore, 'rowsOf' | 'goersOf'>; networks?: Pick<NetworkStore, 'fromNetworks'> }) {
  return {
    // The same that is counted in /numbers.
    below(id: string, there: FromNetworks | null): Row[] {
      try {
        return merge(store.rowsOf(id), there).map((r) => ({ ...r, people: r.people.slice(0, 100).map(plain) }))
      } catch (err) {
        console.error(err)
        return []
      }
    },
    // One kind, without `leave`.
    one(id: string, kind: RowKind, leave: Leave, newest: string): Line | null {
      const there = kind === 'like' || kind === 'repost' ? networks?.fromNetworks(id) ?? null : null
      const row = merge(store.rowsOf(id, { kind, leave, most: MAX_IN_LINE, newest }), there).find((r) => r.kind === kind && r.people.length)
      return row ? { count: row.count, ...inLine(row.people, newest) } : null
    },
    // Who answered an event, without `leave`. said: how many go, perhaps or not.
    goers(id: string, leave: Leave, newest: string): (Line & { said: { yes: number; maybe: number; no: number } }) | null {
      const all = store.goersOf(id, leave), said = { yes: 0, maybe: 0, no: 0 }
      if (!all.length) return null
      for (const { answer } of all) said[answer === 'interested' ? 'maybe' : answer]++
      const people = all.map(({ name, site, url, picture, member, ids }): Told => (member
        ? { name, from: null, handle: `@${member.handle}`, site: null, url, picture: member.avatar && `${url}/avatar.jpg?v=${member.avatar}`, ids }
        : { name: name || site || '', from: 'web', handle: null, site, url, picture, ids }))
      return { count: all.length, ...inLine(people, newest), said }
    },
  }
}
