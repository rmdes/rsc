// Bridgy (https://brid.gy) sends what happened on Mastodon or Bluesky as webmentions, from a page for each:
// brid.gy/<kind>/<network>/<account>/<post>/<id>. That id is the one the network gave, and RSC keeps the same for what it
// read there itself: of an answer its own, of a like or a share who it is from. Imports nothing: migration 56 uses it.
const KINDS = new Set(['comment', 'like', 'repost', 'react'])

export function bridged(page: string): { network: 'mastodon' | 'bluesky'; id: string } | null {
  const u = URL.canParse(page) ? new URL(page) : null
  if (!u || u.hostname !== 'brid.gy') return null
  const [, kind, network, , , id, more] = u.pathname.split('/')
  if (!KINDS.has(kind) || (network !== 'mastodon' && network !== 'bluesky') || !id || more) return null
  // Bluesky's ids are addresses, written twice over in it.
  try { return { network, id: decodeURIComponent(decodeURIComponent(id)) } } catch { return null }
}
