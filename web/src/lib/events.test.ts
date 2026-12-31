import { afterEach, expect, test } from 'vitest'
import { render } from 'svelte/server'
import { forReader, isOver, tile, whenText } from './events.ts'
const { default: EventCard } = await import('./EventCard.svelte')

const NOW = Date.parse('2026-12-31T12:00Z')
const at = (start: string, end: string | null = null) => ({ start, end, place: null })

test('when, in words: beside its day the weekday is enough, unless the year is in doubt', () => {
	const say = (start: string, end?: string) => whenText(at(start, end), NOW)
	expect(tile('2027-01-23T10:00')).toEqual({ month: 'Jan', day: '23' })
	expect(say('2027-01-23T10:00+01:00', '2027-01-23T12:30+01:00')).toBe('Saturday, 10:00 to 12:30')
	expect(say('2027-01-23T10:00')).toBe('Saturday, 10:00')
	expect(say('2027-01-23')).toBe('Saturday')
	expect(say('2027-01-23', '2027-01-24')).toBe('Saturday to Sunday 24 January')
	expect(say('2027-01-23T18:00', '2027-01-24T02:00')).toBe('Saturday, 18:00 to Sunday 24 January, 02:00')
	expect(say('2028-01-22T10:00')).toBe('Saturday 22 January 2028, 10:00')
})

const TZ = process.env.TZ
afterEach(() => { process.env.TZ = TZ })
test('in the reader\'s own time, where that is another and can be known', () => {
	process.env.TZ = 'Europe/Brussels'
	expect(forReader(at('2027-01-23T10:00Z', '2027-01-23T12:30Z'))).toBe('11:00 to 13:30')
	expect(forReader(at('2027-01-23T10:00+01:00'))).toBeNull()
	expect(forReader(at('2027-01-23T10:00'))).toBeNull() // no zone was given
	expect(forReader(at('2027-01-23'))).toBeNull()
	expect(forReader(at('2027-01-23T20:00-08:00', '2027-01-23T22:00-08:00'))).toBe('Sunday 24 January, 05:00 to 07:00')
	expect(forReader(at('2027-01-23T21:00Z', '2027-01-23T23:30Z'))).toBe('22:00 to Sunday 24 January, 00:30')
	expect(forReader(at('2027-07-23T10:00Z'))).toBe('12:00') // summer time
})

test('over at its end; without one with the day; without a zone when it is over everywhere', () => {
	const over = (now: string, ...e: [string, string?]) => isOver(at(...e), Date.parse(now))
	expect(over('2027-01-23T11:29Z', '2027-01-23T10:00+01:00', '2027-01-23T12:30+01:00')).toBe(false)
	expect(over('2027-01-23T11:31Z', '2027-01-23T10:00+01:00', '2027-01-23T12:30+01:00')).toBe(true)
	expect(over('2027-01-23T22:00Z', '2027-01-23T10:00+01:00')).toBe(false)
	expect(over('2027-01-23T23:30Z', '2027-01-23T10:00+01:00')).toBe(true)
	expect(over('2027-01-24T11:00Z', '2027-01-23')).toBe(false)
	expect(over('2027-01-24T13:00Z', '2027-01-23')).toBe(true)
	expect(over('2027-01-24T13:00Z', '2027-01-23T10:00', '2027-01-23T12:00')).toBe(true)
})

test('the card: every word of it is text', () => {
	const { body } = render(EventCard, { props: { event: { start: '2027-01-23T10:00', end: null, place: '<b>Quay</b>' }, title: '<img src=x>', href: 'https://tide.example/1', site: 'tide.example' } } as never)
	expect(body).not.toMatch(/<img|<b>Quay/)
	expect(body.replace(/<[^>]*>/g, '')).toContain('&lt;b>Quay&lt;/b> · tide.example')
	expect(body).toMatch(/<time [^>]*datetime="2027-01-23T10:00"/)
	expect(body).not.toContain('For you')
})
