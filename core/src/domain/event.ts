// When and where an event is (https://microformats.org/wiki/h-event), from a page or a followed list. Every word
// is a stranger's: plain text. No parser here, so any thread may load it.
import { short } from './profile.ts'

// start and end: as written there, "2027-01-23" or "2027-01-23T10:00" with "+01:00", "Z" or nothing behind it.
// The wall clock at the place is what people go by, so it is never turned into another zone here.
export interface EventDto { start: string; end: string | null; place: string | null; cancelled?: true }

const WHEN = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i
const TIME = /^(\d{2}:\d{2}(?::\d{2})?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i

function when(v: string | null): string | null {
  const m = v && v.length < 64 ? WHEN.exec(v.trim()) : null
  if (!m) return null
  const [, day, time, zone] = m
  const offset = !zone ? '' : /z/i.test(zone) ? 'Z' : `${zone.slice(0, 3)}:${zone.length > 3 ? zone.slice(-2) : '00'}`
  const said = time ? `${day}T${time}${offset}` : day
  // Of a real day: the 31st of February becomes March, and is then not what was said.
  const at = Date.parse(`${day}T00:00Z`)
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day) && !Number.isNaN(Date.parse(time ? said : day)) ? said : null
}

// Properties as the parser gives them (lists, and nested in `properties`) or as JF2 (bare).
type Props = Record<string, unknown>
const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v)
const inner = (v: unknown): Props | null => {
  const o = first(v)
  return typeof o !== 'object' || o === null ? null : ((o as { properties?: Props }).properties ?? o as Props)
}
const say = (v: unknown): string | null => {
  const s = first(v), said = typeof s === 'string' ? s : typeof s === 'object' && s !== null && typeof (s as Props).value === 'string' ? (s as Props).value as string : null
  return said?.trim() || null
}

// Name, town and country. A street is private to RSC, also a venue's (takeOutPrivate in hcard.ts).
function placeOf(v: unknown): string | null {
  const p = inner(v)
  if (!p) {
    const text = say(v)
    return text && !/^(?:https?|geo):/i.test(text) ? short(text, 200) : null
  }
  const at = inner(p.adr) ?? p
  const parts = [say(p.name), say(at.locality), say(at['country-name'])].filter((s): s is string => s !== null && !/^https?:/i.test(s))
  return short([...new Set(parts)].join(', '), 200)
}

export function eventOf(p: Props): EventDto | null {
  const start = when(say(p.start))
  if (!start) return null
  const said = say(p.end), only = said && TIME.exec(said)
  // "to 18:00" is on the day it starts, in the same zone.
  const full = when(only ? `${start.slice(0, 10)}T${said}` : said), zone = start.slice(16)
  const end = full?.length === 16 && zone ? full + zone : full
  return { start, end: end && !isBefore(end, start) ? end : null, place: placeOf(p.location), ...(/^cancell?ed$/i.test(say(p.status) ?? '') && { cancelled: true }) }
}

// By the days, where one of them has no time.
const isBefore = (a: string, b: string): boolean => (a.length > 10 && b.length > 10 ? Date.parse(a) < Date.parse(b) : a.slice(0, 10) < b.slice(0, 10))

// What a member or their app says of an event they make. A word for what is wrong with it: here nothing is left out silently.
export function eventInput(v: unknown): EventDto | 'start' | 'end' | 'place' {
  const { start, end, place } = Object(v) as Props
  const event = eventOf({ start, end, location: place })
  if (!event) return 'start'
  if (event.end === null && end !== undefined && end !== null && end !== '') return 'end'
  if (event.place === null && place !== undefined && place !== null && place !== '') return 'place'
  return event
}

// Over everywhere, whatever the zone.
export const isPast = ({ start, end }: EventDto, now = Date.now()): boolean => Date.parse(`${(end ?? start).slice(0, 10)}T23:59-12:00`) < now

// What is stored, read back. Null for what is not an event.
export function readEvent(json: string | null): EventDto | null {
  return json === null ? null : JSON.parse(json) as EventDto
}

export const RSVPS = ['yes', 'no', 'maybe', 'interested'] as const
export type Rsvp = (typeof RSVPS)[number]
// Any case, by the standard. Null: some other word, which says nothing.
export const rsvpOf = (v: unknown): Rsvp | null => {
  const said = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return RSVPS.find((r) => r === said) ?? null
}
