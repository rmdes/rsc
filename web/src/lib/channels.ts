// A member's channels (core/src/logical/channels.ts). Only for themselves.
export interface Channel { id: string; name: string; kind: 'people' | 'feeds' | 'own'; unread: number; opml?: string; isPublic?: true } // opml: the key in the address of its OPML feed
export type FollowKind = 'feed' | 'person' | 'tag'
// ref: the id of the feed or member, or the key of the tag. channels: where it is.
export interface Followed { kind: FollowKind; ref: string; since: string; isPerson: boolean; waiting: boolean; channels: string[] }
export interface Channels { channels: Channel[]; all: number; follows: Followed[] }

// A channel on a member's profile. holds: the feeds and people in it that are public, by their ids.
export interface SharedChannel { name: string; opml: string; holds: string[] }
export const opmlPath = (handle: string, key: string): string => `/u/${encodeURIComponent(handle)}/opml/${encodeURIComponent(key)}.opml`

// What the load of Following depends on: read again when something came or was read.
export const FOLLOWING = 'app:following'
export const shownCount = (n: number): string => (n > 999 ? '999+' : String(n))
export const channelHref = (id?: string | null): string => `/?tab=personal${id ? `&channel=${encodeURIComponent(id)}` : ''}`
// As core keeps a followed tag (tagRef there).
export const tagRef = (t: { tag: string; author?: { id: string } | null; publisher?: { id: string } | null }): string => `${t.tag} ${t.author?.id ?? ''} ${t.publisher?.id ?? ''}`
