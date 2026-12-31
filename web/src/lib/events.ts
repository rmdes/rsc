// When an event is, in words, and the answers to it. start and end stand as they were written there: "2027-01-23" or
// "2027-01-23T10:00", with "+01:00", "Z" or nothing behind it (core/src/domain/event.ts).
export interface EventInfo { start: string; end: string | null; place: string | null; cancelled?: true }
// Who goes to it (core/src/logical/going.ts). url: a member's page, or the answer on its own site.
export interface Goer { answer: Rsvp; name: string; site: string | null; url: string; picture: string | null; member: { handle: string; avatar: string | null } | null; words: { id: string; text: string } | null }

export type Rsvp = 'yes' | 'interested' | 'maybe' | 'no'
// said: what stands below a name; of: in one line with the event's name after it.
export const ANSWERS: { is: Rsvp; label: string; said: string; of: string }[] = [
	{ is: 'yes', label: 'Going', said: 'is going', of: 'is going to' },
	{ is: 'interested', label: 'Interested', said: 'is interested', of: 'is interested in' },
	{ is: 'maybe', label: 'Maybe', said: 'might go', of: 'might go to' },
	{ is: 'no', label: 'Can’t go', said: 'is not going', of: 'is not going to' }
]
export const isRsvp = (v: unknown): v is Rsvp => ANSWERS.some((a) => a.is === v)

const in_ = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' })
const MONTH = in_({ month: 'short' }), WEEKDAY = in_({ weekday: 'long' }), DATE = in_({ weekday: 'long', day: 'numeric', month: 'long' }), YEAR = in_({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const HALF_YEAR_MS = 183 * 86_400_000

const dayOf = (at: string) => new Date(`${at.slice(0, 10)}T00:00Z`)
const timeOf = (at: string) => at.slice(11, 16)
export const tile = (at: string) => ({ month: MONTH.format(dayOf(at)), day: String(Number(at.slice(8, 10))) })

function span(start: string, end: string | null, day: (d: Date) => string): string {
	const from = [day(dayOf(start)), timeOf(start)].filter(Boolean).join(', ')
	if (!end) return from
	const sameDay = end.slice(0, 10) === start.slice(0, 10)
	if (sameDay) return timeOf(end) ? `${from} to ${timeOf(end)}` : from
	return `${from} to ${[DATE.format(dayOf(end)), timeOf(end)].filter(Boolean).join(', ')}`
}

// The month and the day stand beside it (tile), so the weekday is enough, unless the year is in doubt.
export const whenText = ({ start, end }: EventInfo, now = Date.now()): string =>
	span(start, end, (d) => (Math.abs(+d - now) > HALF_YEAR_MS ? YEAR.format(d).replace(',', '') : WEEKDAY.format(d)))

// The same in the reader's own time; null where that is no other, or nobody can know. Only in the browser.
export function forReader({ start, end }: EventInfo): string | null {
	if (start.length < 17) return null // no zone was given
	const here = (at: string) => {
		const d = new Date(at)
		return new Date(+d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
	}
	const from = here(start)
	if (from === start.slice(0, 16)) return null
	const to = end && end.length > 16 ? here(end) : null
	return from.slice(0, 10) === start.slice(0, 10) ? `${timeOf(from)}${to ? ` to ${to.slice(0, 10) === from.slice(0, 10) ? timeOf(to) : `${DATE.format(dayOf(to))}, ${timeOf(to)}`}` : ''}` : span(from, to, (d) => DATE.format(d))
}

// Without an end it lasts the day. Without a zone it is over when it is over everywhere.
export function isOver({ start, end }: EventInfo, now = Date.now()): boolean {
	const last = end ?? start.slice(0, 10), zone = start.slice(16) || '-12:00'
	return Date.parse(last.length === 10 ? `${last}T23:59${zone}` : last.length === 16 ? last + zone : last) < now
}

// ---- making one ----

// As the fields of a form hold it. Days as 2027-01-23, times as 10:00, '' for what is not said.
export type When = Record<'day' | 'time' | 'endDay' | 'endTime' | 'place', string>
export const noWhen = (): When => ({ day: '', time: '', endDay: '', endTime: '', place: '' })
export const whenOf = ({ start, end, place }: EventInfo): When => ({ day: start.slice(0, 10), time: timeOf(start), endDay: end?.slice(0, 10) ?? '', endTime: end ? timeOf(end) : '', place: place ?? '' })
// Of a draft or a form, whatever else is in it.
export const whenIn = (get: (name: string) => unknown): When => Object.fromEntries(Object.keys(noWhen()).map((k) => [k, String(get(k) ?? '').trim()])) as When

// How far this device's clock is from UTC at that moment there: "+01:00". '' without a time.
export function zoneAt(day: string, time: string): string {
	const at = new Date(`${day}T${time}`)
	if (!day || !time || Number.isNaN(+at)) return ''
	const m = -at.getTimezoneOffset(), two = (n: number) => String(Math.floor(n)).padStart(2, '0')
	return `${m < 0 ? '-' : '+'}${two(Math.abs(m) / 60)}:${two(Math.abs(m) % 60)}`
}
// What core takes, or what is missing. An end without a day is on the first one.
export function eventFrom({ day, time, endDay, endTime, place }: When, zone: { start: string; end: string }): EventInfo | string {
	if (!day) return 'Say on which day it starts.'
	if (endTime && !time) return 'Say at what time it starts, too.'
	const at = (d: string, t: string, z: string) => (t ? `${d}T${t}${z}` : d)
	return { start: at(day, time, zone.start), end: endDay || endTime ? at(endDay || day, endTime, zone.end) : null, place: place || null }
}
// What core says is wrong with it.
export const EVENT_REFUSED: Record<string, string> = { start: 'That is no day.', end: 'It ends before it starts.', place: 'Write the place in words, not as an address of a page.' }

export const takesAnswers = (event: EventInfo): boolean => !event.cancelled && !isOver(event)
// With the day, the month and the year.
export const whenFull = ({ start, end }: EventInfo): string => span(start, end, (d) => YEAR.format(d).replace(',', ''))

// For calendars (RFC 5545). Apple's takes no time with an offset, only UTC or the clock at the place, always with seconds:
// https://indieweb.org/Add_to_Calendar
export function calendarOf({ start, end, place, cancelled }: EventInfo, { title, url, changedAt }: { title: string; url: string; changedAt: string }): string {
	const utc = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
	const at = (v: string) => (v.length === 16 ? `:${v.replace(/[-:]/g, '')}00` : `:${utc(v)}`)
	const day = (v: string, more = 0) => `;VALUE=DATE:${new Date(+dayOf(v) + more * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')}`
	const whole = start.length === 10 // its end is the day after the last one
	const last = whole ? day(end ?? start, 1) : end && end.length > 10 && end.length > 16 === start.length > 16 ? at(end) : null // two clocks that nobody can compare: no end
	const text = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\s+/g, ' ')
	const lines = [
		'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RSC//Events//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
		`UID:${text(url)}`, `DTSTAMP:${utc(changedAt)}`, `DTSTART${whole ? day(start) : at(start)}`, ...(last ? [`DTEND${last}`] : []),
		`SUMMARY:${text(title)}`, ...(place ? [`LOCATION:${text(place)}`] : []), `URL:${url}`, ...(cancelled ? ['STATUS:CANCELLED'] : []),
		'END:VEVENT', 'END:VCALENDAR'
	]
	return lines.map(fold).join('\r\n') + '\r\n'
}
// At most 75 bytes in a line; the next one goes on after a space.
function fold(line: string): string {
	const bytes = (s: string) => new TextEncoder().encode(s).length
	let out = '', now = ''
	for (const c of line) {
		if (bytes(now + c) > 74) { out += `${now}\r\n `; now = '' }
		now += c
	}
	return out + now
}
