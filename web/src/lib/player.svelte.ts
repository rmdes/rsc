import { flushSync } from 'svelte'

// PROTOTYPE. The one thing that plays, wherever one is on the site, and what comes after it. Its element
// stays in its post until that is left; then it moves here in one go, so that the sound does not stop.
export type Track = { src: string; video: boolean; title: string; who: string; href: string }
const KEY = 'rsc:player-small'
const remembered = () => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }
export const player = $state({ now: null as Track | null, queue: [] as Track[], away: false, small: false, list: false, playing: false, at: 0, length: 0 })
let el: HTMLMediaElement | null = null
let home: IntersectionObserver | undefined
let host: HTMLElement | null = null
export const setHost = (h: HTMLElement) => { host = h; player.small = remembered(); return () => { host = null } }
export function size(small: boolean) {
	player.small = small
	player.list = false
	try { localStorage.setItem(KEY, small ? '1' : '0') } catch { /* not remembered */ }
}

const sync = () => { if (el) { player.playing = !el.paused; player.at = el.currentTime; player.length = Number.isFinite(el.duration) ? el.duration : 0 } }
const EVENTS = ['play', 'pause', 'timeupdate', 'durationchange']
const ended = () => { sync(); if (player.queue.length) next() }
function listen(media: HTMLMediaElement) { el = media; for (const n of EVENTS) media.addEventListener(n, sync); media.addEventListener('ended', ended) }
function unlisten() { if (el) { for (const n of EVENTS) el.removeEventListener(n, sync); el.removeEventListener('ended', ended) } }

// What a sound or video in a post is, read off the post around it.
export function trackOf(within: Element, src: string, video: boolean): Track {
	const post = within.closest('.post, article, li')
	const who = post?.querySelector('.byline strong, .name, strong')?.textContent?.trim() ?? ''
	const title = post?.querySelector('h2, .title')?.textContent?.trim() || within.closest('figure')?.querySelector('figcaption')?.textContent || who
	return { src, video, title, who, href: post?.querySelector('a[href^="/post/"]')?.getAttribute('href') ?? location.pathname }
}

export function started(e: Event) {
	const media = e.target
	if (!(media instanceof HTMLMediaElement) || media === el) return
	const src = media.getAttribute('src') ?? ''
	// Back at the post of what plays: it goes on from there.
	const from = player.now?.src === src ? player.at : 0
	const { queue } = player
	stop()
	player.queue = queue.filter((t) => t.src !== src)
	if (from) media.currentTime = from
	player.now = trackOf(media, src, media instanceof HTMLVideoElement)
	listen(media)
	home = new IntersectionObserver(([x]) => { if (!x.isIntersecting && media === el) leave() })
	home.observe(media)
	sync()
}
// A copy that does not play stands in its place, so the post keeps its player and the page its height.
export function leave() {
	if (!el || player.away || !host) return
	home?.disconnect()
	flushSync(() => { player.away = true })
	const { height } = el.getBoundingClientRect()
	const copy = el.cloneNode() as HTMLMediaElement
	if (el instanceof HTMLVideoElement) copy.style.height = `${height}px`
	el.controls = false
	el.before(copy)
	host.append(el)
}
export const toggle = () => { if (el) void (el.paused ? el.play() : el.pause()) }
export const seek = (s: number) => { if (el) el.currentTime = s }
export function stop() {
	home?.disconnect()
	unlisten()
	if (el) { el.pause(); if (player.away) el.remove() }
	el = null
	Object.assign(player, { now: null, queue: [], away: false, list: false, playing: false, at: 0, length: 0 })
}

export const queued = (src: string) => player.queue.some((t) => t.src === src)
export const unqueue = (src: string) => { player.queue = player.queue.filter((t) => t.src !== src); if (!player.queue.length) player.list = false }
export const enqueue = (t: Track) => { if (!queued(t.src)) player.queue.push(t) }
// The same element goes on with the next one: a phone lets a new one start only after a tap.
export function next(src = player.queue[0]?.src) {
	const track = player.queue.find((t) => t.src === src)
	if (!track || !el || !host) return
	leave()
	unqueue(track.src)
	let media = el
	if (track.video && !(el instanceof HTMLVideoElement)) {
		unlisten()
		el.pause()
		el.remove()
		media = document.createElement('video')
		media.setAttribute('playsinline', '')
		host.append(media)
		listen(media)
	}
	player.now = track
	player.at = player.length = 0
	media.src = track.src
	void media.play().catch(sync)
}
