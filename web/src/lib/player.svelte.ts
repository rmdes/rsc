import { recall, remember } from './remember.ts'

// The one sound or video that plays, and what comes after it. It starts in its post, in the browser's own
// player. When the post scrolls out of view or goes away, the element itself moves to Player.svelte in one
// go: browsers pause a media element only if it is still out of the page when the script is done.
export type Track = { src: string; video: boolean; title: string; who: string; href: string }
interface Place { node: HTMLMediaElement; about: () => Track; start: () => void } // where a post has a player

const COOKIE = 'player' // 'small' or 'open'
const EVENTS = ['play', 'pause', 'timeupdate', 'durationchange'] as const

export const player = $state({
	now: null as Track | null,
	queue: [] as Track[],
	away: false, // out of its post, so the bar shows
	small: false,
	list: false, // what comes next is unfolded
	playing: false,
	failed: false,
	at: 0,
	length: 0
})
let el: HTMLMediaElement | null = null
let here: Place | null = null // null once `el` has left its post
let host: HTMLElement | null = null
let view: IntersectionObserver | undefined

export function setHost(node: HTMLElement) {
	host = node
	player.small = recall(COOKIE) === 'small'
	return () => {
		stop()
		host = null
	}
}
export function resize(small: boolean) {
	player.small = small
	player.list = false
	remember(COOKIE, small ? 'small' : 'open')
}

function sync() {
	if (!el) return
	player.playing = !el.paused
	player.at = el.currentTime
	player.length = Number.isFinite(el.duration) ? el.duration : 0
}
const over = () => {
	sync()
	next()
}
const broken = () => {
	if (!next()) player.failed = true
	sync()
}
function take(node: HTMLMediaElement) {
	el = node
	for (const name of EVENTS) node.addEventListener(name, sync)
	node.addEventListener('ended', over)
	node.addEventListener('error', broken)
}
function release() {
	for (const name of EVENTS) el?.removeEventListener(name, sync)
	el?.removeEventListener('ended', over)
	el?.removeEventListener('error', broken)
	el = null
}

// For a sound or video in a post. `about` is asked only when it is needed: it must not run again, and so
// take the element away, whenever the post is read anew.
export const playable = (about: () => Track) => (node: HTMLMediaElement) => {
	const place: Place = { node, about, start: () => begin(place) }
	node.addEventListener('play', place.start)
	return () => {
		place.node.removeEventListener('play', place.start)
		if (here === place) leave()
	}
}

function begin(place: Place) {
	if (place === here) return // only paused before
	const now = place.about()
	// What the bar plays is played in its post again: it goes on from there.
	const at = player.now?.src === now.src ? player.at : 0
	const queue = player.queue.filter((t) => t.src !== now.src)
	stop()
	here = place
	Object.assign(player, { now, queue })
	take(place.node)
	if (at) place.node.currentTime = at
	view = new IntersectionObserver((seen) => { if (!seen.at(-1)!.isIntersecting) leave() })
	view.observe(place.node)
	sync()
}

// A copy that is silent stands where it was, so the post keeps its player and the page its height.
function leave() {
	if (!el || !here || !host) return
	view?.disconnect()
	const place = here
	const { height } = el.getBoundingClientRect()
	const copy = el.cloneNode() as HTMLMediaElement
	if (height) copy.style.height = `${height}px`
	el.removeEventListener('play', place.start) // in the bar it is no longer this post's
	copy.addEventListener('play', place.start)
	place.node = copy
	here = null
	el.controls = false
	el.before(copy)
	host.append(el)
	player.away = true
}

export const toggle = () => { if (el) void (el.paused ? play() : el.pause()) }
export const seek = (seconds: number) => { if (el) el.currentTime = Math.max(0, seconds) }
// Refused where the browser wants a tap first; the button then says Play.
const play = () => el?.play().catch(sync)

export function stop() {
	view?.disconnect()
	const node = el
	release()
	node?.pause()
	if (!here) node?.remove()
	here = null
	Object.assign(player, { now: null, queue: [], away: false, list: false, playing: false, failed: false, at: 0, length: 0 })
}

export const queued = (src: string): boolean => player.queue.some((t) => t.src === src)
export const enqueue = (track: Track) => { if (!queued(track.src)) player.queue.push(track) }
export function unqueue(src: string) {
	player.queue = player.queue.filter((t) => t.src !== src)
	if (!player.queue.length) player.list = false
}

// The first in the queue, or the one that was picked. The same element goes on: a phone that is locked lets a
// new one start only after a tap. Only a sound cannot show a video.
export function next(src = player.queue[0]?.src): boolean {
	const track = player.queue.find((t) => t.src === src)
	if (!track || !el || !host) return false
	leave()
	unqueue(track.src)
	if (track.video && el.tagName !== 'VIDEO') {
		const sound = el
		release()
		sound.pause()
		sound.remove()
		const video = document.createElement('video')
		video.playsInline = true
		host.append(video)
		take(video)
	}
	Object.assign(player, { now: track, failed: false, at: 0, length: 0 })
	el.src = track.src
	void play()
	return true
}
