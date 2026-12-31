// An event in the text of a feed entry: feeds have no word for it, so its date and place stand in the HTML with the
// marks of a page (https://microformats.org/wiki/h-event). What RSC writes there, and what it reads there of others.
import { eventOf, type EventDto } from '../domain/event.ts'
import { attr, textIn, tokensOf, ENOUGH, type Tok } from './acts.ts'

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
// en-GB has a comma after the weekday in some versions of ICU.
const day = (at: string): string => DAY.format(new Date(`${at.slice(0, 10)}T00:00Z`)).replace(',', '')
const time = (at: string): string => at.slice(11, 16)
const zone = (at: string): string => (at.length <= 16 ? '' : at.endsWith('Z') ? ' (UTC)' : ` (UTC${at.slice(16)})`)
const point = (at: string): string => (time(at) ? `${day(at)}, ${time(at)}` : day(at))
export const CANCELLED = 'This event is cancelled.'

// The start, the end and the zone as people read them. The end without its day where that is the same.
function said({ start, end }: EventDto): [string, string | null, string] {
  const sameDay = end !== null && end.slice(0, 10) === start.slice(0, 10)
  const until = end === null || (sameDay && !time(end)) ? null : sameDay ? time(end) : point(end)
  // Summer time may begin while it lasts.
  if (until !== null && zone(end!) !== zone(start)) return [point(start) + zone(start), until + zone(end!), '']
  return [point(start), until, zone(start)]
}
export function whenWords(event: EventDto): string {
  const [from, to, where] = said(event)
  return from + (to === null ? '' : ` to ${to}`) + where
}

export function eventHtml(event: EventDto, name: string): string {
  const [from, to, where] = said(event)
  return `<div class="h-event"><data class="p-name" value="${attr(name)}"></data>${event.cancelled ? `<p><strong><data class="p-status" value="CANCELLED">${CANCELLED}</data></strong></p>` : ''}`
    + `<p><time class="dt-start" datetime="${event.start}">${from}</time>${to === null ? '' : ` to <time class="dt-end" datetime="${event.end}">${to}</time>`}${where}`
    + `${event.place ? `<br><span class="p-location">${attr(event.place)}</span>` : ''}</p></div>`
}
// For who shows the writer's markdown instead.
export function eventMarkdown(event: EventDto): string {
  const place = event.place?.replace(/[\\`*_[\]<>#&~|]/g, '\\$&')
  return [...(event.cancelled ? [`**${CANCELLED}**`] : []), whenWords(event) + (place ? `  \n${place}` : '')].join('\n\n')
}

// ---- reading ----

const MARKED = /\bh-event\b/
const REST = /^(?:to|until|till|at|in|utc[+\-:\d]*|[\p{P}\p{S}\s])*$/iu

function found(content: string): { list: Tok[]; at: number; end: number; event: EventDto } | null {
  if (!MARKED.test(content)) return null
  const list = tokensOf(content.slice(0, ENOUGH))
  const events: number[] = []
  for (let i = 0; i < list.length; i++) {
    const { start, classes, end } = list[i]
    if (!start) continue
    if (classes.includes('h-event')) events.push(i)
    // Somebody else's words. What is inside the event is not another one.
    if (['h-event', 'h-cite', 'h-entry', 'h-feed'].some((c) => classes.includes(c))) i = end ?? list.length
  }
  const [at] = events, end = at === undefined ? undefined : list[at].end
  if (events.length !== 1 || end === undefined) return null // a list of events is no event
  const props: Record<string, unknown> = {}
  for (let i = at + 1; i < end; i++) {
    const t = list[i]
    if (!t.start) continue
    const words = (): string => textIn(list, i).trim()
    for (const c of t.classes) {
      if (c === 'dt-start' || c === 'dt-end') props[c.slice(3)] ??= t.datetime ?? t.value ?? words()
      else if (c === 'p-status') props.status ??= t.value ?? words()
      else if (c === 'p-location') props.location ??= placeIn(list, i) ?? words()
    }
  }
  const event = eventOf(props)
  return event && { list, at, end, event }
}

// Of an address in parts: which part is which, so that the street can stay out.
function placeIn(list: Tok[], at: number): Record<string, string> | null {
  const parts: Record<string, string> = {}
  for (let i = at + 1; i < (list[at].end ?? at); i++) for (const c of list[i].classes) {
    if (['p-name', 'p-locality', 'p-country-name', 'p-street-address'].includes(c)) parts[c.slice(2)] ??= textIn(list, i).trim()
  }
  return Object.keys(parts).length ? parts : null
}

// The one event an entry tells of, and its text without the part that only says when and where: that stands in
// the event's own box. A text inside the marks stays, with all that is around it.
export function eventInText(content: string | null): { event: EventDto; content: string } | null {
  const f = content === null ? null : found(content)
  if (!f) return null
  const { list, at, end, event } = f
  let rest = '', more = false
  for (let i = at + 1; i < end; i++) {
    const t = list[i]
    if (t.start && t.classes.some((c) => ['dt-start', 'dt-end', 'p-location', 'p-status', 'p-name'].includes(c))) { i = t.end ?? i; continue }
    more ||= t.start && ['img', 'video', 'audio', 'a'].includes(t.tag!)
    rest += t.text
  }
  if (more || !REST.test(rest)) return { event, content: content! }
  return { event, content: content!.slice(0, list[at].from) + content!.slice(list[end].to) }
}
