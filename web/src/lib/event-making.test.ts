// Making events: the fields, the calendar file, and who goes.
import { render } from 'svelte/server'
import { expect, test } from 'vitest'
import EventCard from './EventCard.svelte'
import EventFields from './EventFields.svelte'
import Going from './Going.svelte'
import { calendarOf, eventFrom, noWhen, takesAnswers, whenFull, whenIn, whenOf, zoneAt, type Goer } from './events'

const WALK = { start: '2099-01-23T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'The old steps, North Quay' }
const zone = { start: '+01:00', end: '+01:00' }

test('the fields of a form are an event, and back', () => {
	expect(eventFrom(whenOf(WALK), zone)).toEqual(WALK)
	const from = (over: object, z = zone) => eventFrom({ ...noWhen(), day: '2099-01-23', ...over }, z)
	expect(from({})).toEqual({ start: '2099-01-23', end: null, place: null })
	expect(from({ time: '10:00', endTime: '12:30' })).toEqual({ ...WALK, place: null }) // on the same day
	expect(from({ endDay: '2099-01-25' })).toMatchObject({ start: '2099-01-23', end: '2099-01-25' })
	expect(from({ time: '10:00' }, { start: '', end: '' })).toMatchObject({ start: '2099-01-23T10:00' }) // without scripts
	expect(from({ day: '' })).toMatch(/which day/)
	expect(from({ endTime: '12:00' })).toMatch(/what time/)
	const sent = new Map([['day', ' 2099-01-23 '], ['other', 'x']])
	expect(whenIn((k) => sent.get(k))).toEqual({ ...noWhen(), day: '2099-01-23' })
	expect(zoneAt('', '10:00') + zoneAt('2099-01-23', '')).toBe('')
	expect(zoneAt('2099-01-23', '10:00')).toMatch(/^[+-]\d\d:\d\d$/)
})

test('answers are taken until it is over or cancelled', () => {
	expect([takesAnswers(WALK), takesAnswers({ ...WALK, cancelled: true }), takesAnswers({ ...WALK, start: '2020-01-01', end: null })]).toEqual([true, false, false])
	expect(whenFull(WALK)).toBe('Friday 23 January 2099, 10:00 to 12:30')
})

test('the calendar file', () => {
	const of = (event: object, title = 'Low-tide walk') => calendarOf({ ...WALK, ...event }, { title, url: 'https://rsc.test/post/1', changedAt: '2026-12-31T18:00:00.123Z' }).split('\r\n')
	expect(of({})).toEqual([
		'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RSC//Events//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', 'UID:https://rsc.test/post/1', 'DTSTAMP:20261231T180000Z',
		'DTSTART:20990123T090000Z', 'DTEND:20990123T113000Z', 'SUMMARY:Low-tide walk', 'LOCATION:The old steps\\, North Quay', 'URL:https://rsc.test/post/1', 'END:VEVENT', 'END:VCALENDAR', ''
	])
	expect(of({ start: '2099-01-23T10:00', end: null })).toContain('DTSTART:20990123T100000') // the clock at the place
	const whole = of({ start: '2099-01-30', end: '2099-01-31' })
	expect(whole).toContain('DTSTART;VALUE=DATE:20990130')
	expect(whole).toContain('DTEND;VALUE=DATE:20990201')
	expect(of({ cancelled: true })).toContain('STATUS:CANCELLED')
	expect(of({ start: '2099-01-23T10:00' }).some((l) => l.startsWith('DTEND'))).toBe(false)
	// A stranger's name cannot add a line.
	expect(of({}, 'A\r\nATTACH:x;y')).toContain('SUMMARY:A ATTACH:x\\;y')
	const long = of({}, 'Écoute '.repeat(40))
	expect(long.every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true)
	expect(long.join('\r\n').replace(/\r\n /g, '')).toContain(`SUMMARY:${'Écoute '.repeat(40)}`)
})

const goer = (over: Partial<Goer>): Goer => ({ answer: 'yes', name: 'Ann', site: null, url: '/u/ann', picture: null, member: { handle: 'ann', avatar: null }, words: null, ...over })
const rosa = goer({ name: 'Rosa <b>', site: 'rosa.example', url: 'https://rosa.example/1', member: null })

test('who goes, with the site of those from elsewhere', () => {
	const { body } = render(Going, { props: { goes: [goer({}), rosa, goer({ answer: 'no', name: 'Tom', url: '/u/tom' }), goer({ answer: 'maybe', name: 'Bob', url: 'javascript:x', member: null, site: 'x' })] } })
	const said = body.replace(/<!--.*?-->/g, '')
	expect(said).toMatch(/Going <span[^>]*>2<\/span>/)
	expect(said).toMatch(/<a href="https:\/\/rosa.example\/1" rel="nofollow noopener"[^>]*>Rosa &lt;b><\/a>/)
	expect(said).toContain('1 can’t go')
	expect(said).not.toContain('javascript:')
	expect(said).not.toMatch(/Interested/)
	expect(render(Going, { props: { goes: [] } }).body).not.toContain('<div')
	// Cancelled: folded, and the link that their sites look for is there.
	const off = render(Going, { props: { goes: [rosa], cancelled: true } }).body
	expect(off).toContain('1 had answered')
	expect(off).toContain('https://rosa.example/1')
	expect(off).not.toContain('<h3')
})

test('a cancelled event says so; other sites can read the marks', () => {
	const card = (event: object, mf = true) => render(EventCard, { props: { event: { ...WALK, ...event }, title: 'Walk', href: '/post/1', site: 'RSC', mf } }).body.replace(/<!--.*?-->/g, '')
	expect(card({})).toMatch(/dt-start[^>]*datetime="2099-01-23T10:00\+01:00"/)
	expect(card({})).toMatch(/class="dt-end" value="2099-01-23T12:30\+01:00"/)
	expect(card({})).toMatch(/p-location[^>]*>The old steps, North Quay</)
	expect(card({}, false)).not.toMatch(/p-name|dt-start|p-location|dt-end/)
	expect(card({ cancelled: true })).toContain('This event is cancelled.')
	expect(card({ cancelled: true })).toContain('value="CANCELLED"')
})

test('without scripts the time is that of the place, and a change keeps the zone it had', () => {
	const fields = (was: typeof WALK | null) => render(EventFields, { props: { when: was ? whenOf(was) : noWhen(), was } }).body
	expect(fields(null)).toContain('The time is that of the place.')
	expect(fields(null)).toMatch(/name="zone" value=""/)
	expect(fields(WALK)).toMatch(/name="zone" value="\+01:00"/)
	expect(fields({ ...WALK, start: '2027-03-27T20:00+01:00', end: '2027-03-28T10:00+02:00' })).toMatch(/name="endZone" value="\+02:00"/)
	expect(fields(WALK)).toContain('Time as before (UTC+01:00)')
})
