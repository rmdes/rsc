import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, afterNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))

import { enqueue, next, playable, player, queued, resize, seek, setHost, stop, toggle, unqueue, type Track } from './player.svelte.ts'

// As much of a media element as the player uses. `parent` is where it stands.
class Media extends EventTarget {
	tagName: string
	src = ''
	controls = true
	paused = true
	currentTime = 0
	duration = 100
	playsInline = false
	refuses = false
	style: Record<string, string> = {}
	parent: Media[] | null = null
	constructor(kind = 'audio') { super(); this.tagName = kind.toUpperCase() }
	async play() {
		if (this.refuses) throw new Error('a tap is needed')
		if (!this.paused) return
		this.paused = false
		this.dispatchEvent(new Event('play'))
	}
	pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')) } }
	getBoundingClientRect() { return { height: 54 } }
	cloneNode() { return Object.assign(new Media(this.tagName), { src: this.src }) }
	remove() { if (this.parent) this.parent.splice(this.parent.indexOf(this), 1); this.parent = null }
	before(other: Media) { this.parent?.splice(this.parent.indexOf(this), 0, other); other.parent = this.parent }
}
const track = (n: number, video = false): Track => ({ src: `https://x.test/${n}`, video, title: `Episode ${n}`, who: 'Ann', href: `/post/${n}` })
let inBar: Media[]
let scroll: (inView: boolean) => void
let cookie = ''
let away: () => void

// A post with a sound or video in it, on the page.
function post(t: Track) {
	const media = Object.assign(new Media(t.video ? 'video' : 'audio'), { src: t.src })
	const place = [media]
	media.parent = place
	return { media, place, gone: playable(() => t)(media as never) }
}

beforeEach(() => {
	cookie = ''
	inBar = []
	vi.stubGlobal('location', { protocol: 'http:' })
	vi.stubGlobal('document', { createElement: (kind: string) => new Media(kind), get cookie() { return cookie }, set cookie(v: string) { cookie = v.split(';')[0] } })
	vi.stubGlobal('IntersectionObserver', class {
		constructor(seen: (e: object[]) => void) { scroll = (isIntersecting) => seen([{ isIntersecting }]) }
		observe() {}
		disconnect() {}
	})
	away = setHost({ append: (m: Media) => { m.remove(); m.parent = inBar; inBar.push(m) } } as never)
})
afterEach(() => {
	away()
	vi.unstubAllGlobals()
})

test('what plays stays in its post while that is in view, then goes on in the bar; the post keeps a player', async () => {
	const { media, place } = post(track(1))
	await media.play()
	scroll(true)
	expect(player).toMatchObject({ now: track(1), away: false, playing: true })
	media.currentTime = 7
	scroll(false)
	expect(player).toMatchObject({ away: true, playing: true })
	expect(inBar).toEqual([media])
	expect([media.paused, media.controls]).toEqual([false, false])
	expect(place).toHaveLength(1)
	expect(place[0]).toMatchObject({ src: media.src, paused: true, controls: true, style: { height: '54px' } })
})

test('a post that goes away, as on another page, leaves the sound; one that only stands there leaves nothing', async () => {
	const one = post(track(1)), other = post(track(2))
	await one.media.play()
	other.gone()
	expect(player.away).toBe(false)
	one.gone()
	expect(player).toMatchObject({ away: true, playing: true })
	expect(inBar).toEqual([one.media])
})

test('played in its post again, it goes on from there, and only once', async () => {
	const { media, place, gone } = post(track(1))
	await media.play()
	enqueue(track(2))
	scroll(false)
	media.currentTime = 42
	media.dispatchEvent(new Event('timeupdate'))
	const copy = place[0]
	await copy.play()
	expect([media.paused, inBar.length, copy.currentTime]).toEqual([true, 0, 42])
	expect(player).toMatchObject({ away: false, playing: true, queue: [track(2)] })
	gone() // the copy now plays there
	expect([copy.paused, inBar[0] === copy, player.away]).toEqual([false, true, true])
})

test('something else in a post takes over and keeps the queue', async () => {
	const one = post(track(1)), two = post(track(2))
	await one.media.play()
	enqueue(track(2))
	enqueue(track(3))
	await two.media.play()
	expect(one.media.paused).toBe(true)
	expect(player).toMatchObject({ now: track(2), queue: [track(3)] })
})

test('the next one follows by itself, in the same element; a video after a sound needs its own', async () => {
	const { media } = post(track(1))
	await media.play()
	enqueue(track(2))
	enqueue(track(2)) // twice is once
	enqueue(track(3, true))
	enqueue(track(4))
	expect(player.queue).toHaveLength(3)
	media.paused = true
	media.dispatchEvent(new Event('ended'))
	expect(player.now).toEqual(track(2))
	expect([inBar[0] === media, media.src, media.paused]).toEqual([true, track(2).src, false])
	media.dispatchEvent(new Event('ended'))
	expect(player.now).toEqual(track(3, true))
	expect(inBar.map((m) => [m.tagName, m.src])).toEqual([['VIDEO', track(3).src]])
	const video = inBar[0]
	video.dispatchEvent(new Event('ended'))
	expect(player).toMatchObject({ now: track(4), queue: [] })
	expect(inBar[0]).toBe(video) // a video element plays sounds too
	video.pause()
	video.dispatchEvent(new Event('ended'))
	expect(player).toMatchObject({ now: track(4), playing: false }) // the last one stays, to be played again
})

test('one can be picked from the queue or taken out of it', async () => {
	await post(track(1)).media.play()
	for (const n of [2, 3, 4]) enqueue(track(n))
	player.list = true
	next(track(3).src)
	expect(player).toMatchObject({ now: track(3), queue: [track(2), track(4)], list: true })
	unqueue(track(2).src)
	expect([queued(track(2).src), queued(track(4).src)]).toEqual([false, true])
	unqueue(track(4).src)
	expect(player.list).toBe(false)
	expect(next()).toBe(false)
})

test('what cannot be played is passed over, and named when nothing follows', async () => {
	const { media } = post(track(1))
	await media.play()
	enqueue(track(2))
	media.dispatchEvent(new Event('error'))
	expect(player).toMatchObject({ now: track(2), failed: false })
	media.dispatchEvent(new Event('error'))
	expect(player).toMatchObject({ now: track(2), failed: true })
})

test('where the browser wants a tap first, the button says Play', async () => {
	const { media } = post(track(1))
	await media.play()
	enqueue(track(2))
	media.paused = true
	media.refuses = true
	media.dispatchEvent(new Event('ended'))
	await new Promise((done) => setTimeout(done))
	expect(player).toMatchObject({ now: track(2), playing: false })
	media.refuses = false
	toggle()
	expect(player.playing).toBe(true)
	toggle()
	expect(player.playing).toBe(false)
	seek(-5)
	expect(media.currentTime).toBe(0)
})

test('closing ends it and forgets the queue; the size is remembered', async () => {
	const { media } = post(track(1))
	await media.play()
	enqueue(track(2))
	scroll(false)
	resize(true)
	stop()
	expect(player).toMatchObject({ now: null, queue: [], away: false, playing: false, small: true })
	expect([media.paused, inBar]).toEqual([true, []])
	player.small = false
	setHost({ append: () => {} } as never)
	expect(player.small).toBe(true)
})

test('a post offers the queue only while something else plays', async () => {
	const { default: PostBody } = await import('./PostBody.svelte')
	const sound = { url: 'https://x.test/1', mimeType: 'audio/mpeg', title: null, sizeBytes: null, durationSeconds: 65 }
	const video = { ...sound, url: 'https://x.test/2', mimeType: 'video/mp4' }
	const html = () => render(PostBody, { props: { post: { id: 'p1', title: 'Two', content: '', contentHtml: '<p>hi</p>', enclosures: [sound, video] } } }).body
	expect(html()).toMatch(/<audio controls[^>]*src="https:\/\/x\.test\/1"[\s\S]*<video controls[^>]*src="https:\/\/x\.test\/2"/)
	expect(html()).not.toContain('queue')
	player.now = track(1)
	expect(html().match(/Add to queue/g)).toHaveLength(1)
	enqueue(track(2))
	expect(html()).toContain('Remove from queue')
})
