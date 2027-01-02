// Who is heard: no database, no network (spec webmentions §2, "Deciding").
import { isIP } from 'node:net'
import { hostUnder } from '../domain/bans.ts'
import { pageKey } from '../domain/same-page.ts'
import type { Does } from '../logical/types.ts'

export type Mode = 'accept' | 'hold' | 'off'
export type Kind = 'reply' | 'repost' | 'like' | 'bookmark' | 'mention'
// The u- classes that say what an entry does with another page. A webmention knows no quote.
export const KINDS: [string, Exclude<Kind, 'mention'>][] = [['in-reply-to', 'reply'], ['repost-of', 'repost'], ['like-of', 'like'], ['bookmark-of', 'bookmark']]
export const ACTS: [string, Does][] = [...KINDS, ['quotation-of', 'quote']]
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
  // Length first: parsing a long host of other characters can block the process for seconds.
  if (typeof v !== 'string' || v.length > 2048 || !URL.canParse(v)) return null
  const u = new URL(v)
  u.hash = ''
  return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && u.href.length <= 2048 && u.hostname.length <= 253 ? u : null
}

// A stranger's picture, which the reader's browser loads from there. https only.
export const pictureAddress = (v: unknown): string | null => { const u = webUrl(v); return u?.protocol === 'https:' ? u.href : null }

// Who a limit counts. One IPv6 connection has a whole /64 of addresses. What is no address
// shares one allowance.
export function clientKey(v: string): string {
  const address = v.split('%')[0] // a zone name is the sender's to choose
  const version = isIP(address)
  if (version !== 6) return version ? address : 'unknown'
  // The URL parser writes every spelling one way: hex groups, one run of zeros as "::".
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  if (groups.slice(0, 6).join(':') !== '0:0:0:0:0:ffff') return groups.slice(0, 4).join(':')
  return groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.') // IPv4 mapped
}

// "a.example." is "a.example": the dot must not get anyone past a block.
const bare = (hostname: string): string => hostname.replace(/\.+$/, '')

// www. is no other site, as in sameHost (domain/same-page.ts). "www.example" keeps its name.
export function siteOf(address: string): string {
  return URL.canParse(address) ? bare(new URL(address).hostname).replace(/^www\.(?=.*\.)/, '') : ''
}

// Only the front page of a site says whose the whole site is.
export const isFront = (url: string): boolean => { const u = new URL(url); return u.pathname === '/' && !u.search }

export function authorKey(url: string | null): string {
  if (!url || !URL.canParse(url)) return ''
  const u = new URL(url)
  u.hostname = bare(u.hostname)
  return pageKey(u.href) ?? ''
}

// A host as siteOf gives it. The URL parser has turned every spelling into the usual one.
export const isAddress = (host: string): boolean => host.startsWith('[') || isIP(host) !== 0

// Limits count a host by its last two labels, so subdomains cannot multiply them.
export function countingHost(host: string): string {
  return isAddress(host) ? host : host.split('.').slice(-2).join('.')
}
