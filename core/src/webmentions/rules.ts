// Who is heard: no database, no network (spec webmentions §2, "Deciding").
import { isIP } from 'node:net'
import { hostUnder } from '../domain/bans.ts'
import { pageKey } from '../domain/same-page.ts'

export type Mode = 'accept' | 'hold' | 'off'
export type Kind = 'reply' | 'repost' | 'like' | 'bookmark' | 'mention'
// authorUrl is an authorKey, '' for a page without an author. A site rule has no
// author and a person block no site.
export interface Rule { byAdmin: boolean; action: 'allow' | 'block'; covers: 'person' | 'site'; site: string; authorUrl: string }

// An allow is for one author on one site, since any page can claim any author. A block
// reaches further: the person on every site, a site with everything under it.
export function decide(sender: { site: string; authorUrl: string }, mode: Mode, rules: Rule[]): 'drop' | 'waiting' | 'shown' {
  const { site, authorUrl } = sender
  const covers = (r: Rule): boolean => r.covers === 'site'
    ? (r.action === 'block' ? hostUnder(site, r.site) : site === r.site)
    : r.action === 'block' ? authorUrl !== '' && r.authorUrl === authorUrl : r.site === site && r.authorUrl === authorUrl
  if (rules.some((r) => r.action === 'block' && covers(r))) return 'drop'
  if (mode !== 'accept') return 'waiting'
  return rules.some((r) => r.action === 'allow' && covers(r)) ? 'shown' : 'waiting'
}

// An address a stranger gave, or null. The fragment names no other page, so it goes.
export function webUrl(v: unknown): URL | null {
  if (typeof v !== 'string' || !URL.canParse(v)) return null
  const u = new URL(v)
  u.hash = ''
  return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && u.href.length <= 2048 ? u : null
}

// "a.example." is "a.example": the dot must not get anyone past a block.
const bare = (hostname: string): string => hostname.replace(/\.+$/, '')

export function siteOf(address: string): string {
  return URL.canParse(address) ? bare(new URL(address).hostname) : ''
}

export function authorKey(url: string | null): string {
  if (!url || !URL.canParse(url)) return ''
  const u = new URL(url)
  u.hostname = bare(u.hostname)
  return pageKey(u.href) ?? ''
}

// Limits count a host by its last two labels, so subdomains cannot multiply them.
export function countingHost(host: string): string {
  return host.startsWith('[') || isIP(host) ? host : host.split('.').slice(-2).join('.')
}
