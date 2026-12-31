// When an event is, in words, and the answers to it. start and end stand as they were written there: "2027-01-23" or
// "2027-01-23T10:00", with "+01:00", "Z" or nothing behind it (core/src/domain/event.ts).
export interface EventInfo { start: string; end: string | null; place: string | null }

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
