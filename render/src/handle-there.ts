// What a page on Bluesky or Mastodon calls its person: "@ria.example", "@sol@social.example". Null: it does not say.
export function handleThere(url: string | null): string | null {
  const u = URL.canParse(url ?? '') ? new URL(url!) : null, name = /^\/(?:profile\/|@)([^/@]+)$/.exec(u?.pathname ?? '')?.[1]
  return !u || !name || name.startsWith('did:') ? null : u.hostname === 'bsky.app' ? `@${name}` : `@${name}@${u.host}`
}
