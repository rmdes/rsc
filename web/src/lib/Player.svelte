<script lang="ts">
	import { markRead } from './read.svelte.ts'
	import { tick } from 'svelte'
	import { beforeNavigate } from '$app/navigation'
	import { next, player, resize, seek, setHost, stop, toggle, unqueue } from './player.svelte.ts'

	// The bar at the foot of every page while something plays whose post is out of view, see player.svelte.ts.
	// Small, it is a round button, and a video is only heard.
	const clock = (seconds: number): string => {
		const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60)]
		return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`
	}
	const now = $derived(player.now)
	const shown = $derived(now !== null && player.away)
	const part = $derived(player.length ? player.at / player.length : 0)

	let box: HTMLElement
	async function change(small: boolean) {
		resize(small)
		await tick()
		box.querySelector<HTMLElement>(small ? '.bubble' : '.play')?.focus()
	}

	beforeNavigate(() => void (player.list = false))

	$effect(() => {
		const id = player.playing && now ? /^\/post\/([^/?#]+)/.exec(now.href)?.[1] : null
		if (id) void markRead(decodeURIComponent(id))
	})

	// While something plays, a link to another site opens beside this one: following it would end the sound.
	function beside(e: MouseEvent) {
		if (!player.playing || e.defaultPrevented) return
		const a = e.target instanceof Element ? e.target.closest('a') : null
		if (!a || a.target || a.origin === location.origin || !/^https?:$/.test(a.protocol)) return
		a.target = '_blank'
		setTimeout(() => a.removeAttribute('target'))
	}

	// The lock screen, headphones and the keyboard's keys.
	$effect(() => {
		if (!('mediaSession' in navigator)) return
		const session = navigator.mediaSession
		session.metadata = now && new MediaMetadata({ title: now.title, artist: now.who })
		const on: Partial<Record<MediaSessionAction, MediaSessionActionHandler | null>> = {
			play: toggle,
			pause: toggle,
			seekbackward: () => seek(player.at - 15),
			seekforward: () => seek(player.at + 30),
			nexttrack: player.queue.length ? () => void next() : null
		}
		for (const [action, does] of Object.entries(on)) {
			try {
				session.setActionHandler(action as MediaSessionAction, now ? does : null)
			} catch {
				// this browser does not know the action
			}
		}
	})
</script>

<svelte:document onclick={beside} />

{#snippet icon(d: string, filled = false)}<svg class={['icon', filled && 'filled']} viewBox="0 0 24 24" aria-hidden="true"><path {d} /></svg>{/snippet}

<section class={['player', !shown && 'off', player.small && 'small', now?.video && 'video']} aria-label="Now playing" bind:this={box}>
	<div class="screen" {@attach setHost}></div>
	{#if shown && now}
		{#if player.small}
			<button type="button" class="bubble" style:--part={part} aria-label="Open the player: {now.title}" onclick={() => change(false)}>
				<span class={['beat', player.playing && 'on']}><i></i><i></i><i></i></span>
			</button>
		{:else}
			{#if player.list}
				<div class="next" id="up-next">
					<h2>Up next</h2>
					<ol>
						{#each player.queue as track (track.src)}
							<li>
								<button type="button" class="pick" onclick={() => next(track.src)}><strong>{track.title}</strong><span>{track.who}{track.video ? ' · video' : ''}</span></button>
								<button type="button" class="quiet" aria-label="Remove {track.title}" onclick={() => unqueue(track.src)}>{@render icon('M18 6 6 18M6 6l12 12')}</button>
							</li>
						{/each}
					</ol>
				</div>
			{/if}
			<div class="bar">
				<button type="button" class="play" aria-label={player.playing ? 'Pause' : 'Play'} onclick={toggle}>{@render icon(player.playing ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M8 5v14l11-7z', true)}</button>
				<a class="what" href={now.href}><strong>{now.title}</strong><span role="status">{player.failed ? 'This one cannot be played.' : now.who}</span></a>
				<span class="time">{clock(player.at)}{#if player.length}<span class="of">&nbsp;/ {clock(player.length)}</span>{/if}</span>
				{#if player.queue.length}
					<button type="button" class="quiet count" aria-expanded={player.list} aria-controls="up-next" aria-label="Up next: {player.queue.length}" onclick={() => (player.list = !player.list)}>{@render icon('M3 6h13M3 12h9M3 18h9M16 12v8l6-4z')}{player.queue.length}</button>
				{/if}
				<button type="button" class="quiet" aria-label="Make the player small" onclick={() => change(true)}>{@render icon('m6 9 6 6 6-6')}</button>
				<button type="button" class="quiet" aria-label="Stop and close" onclick={stop}>{@render icon('M18 6 6 18M6 6l12 12')}</button>
				<input type="range" min="0" max={player.length || 1} step="1" value={player.at} disabled={!player.length} style:--part={part} aria-label="Position" aria-valuetext="{clock(player.at)} of {clock(player.length)}" oninput={(e) => seek(e.currentTarget.valueAsNumber)} />
			</div>
		{/if}
	{/if}
</section>

<style>
	/* Room below the end of the page, or the bar would hide it. */
	:global(body):has(.player:not(.off, .small)) { padding-bottom: 5.5rem; }
	.player { position: fixed; z-index: 4; inset: auto 0 0; display: grid; justify-items: center; padding: 0 var(--space-sm) calc(var(--space-sm) + env(safe-area-inset-bottom)); pointer-events: none; }
	.player > * { pointer-events: auto; }
	.off, .screen { display: none; }
	.video:not(.small) .screen { display: block; justify-self: end; width: min(20rem, 56vw); margin-bottom: var(--space-sm); overflow: hidden; border-radius: var(--radius); background: #000; box-shadow: var(--shadow-lg); }
	.screen :global(video) { display: block; width: 100%; height: auto; }

	.bar, .next { width: 100%; max-width: var(--column); border-radius: var(--radius); background: var(--color-background); box-shadow: var(--shadow-lg); }
	.bar { position: relative; display: flex; align-items: center; gap: var(--space-sm); min-height: 60px; padding: 6px 8px 10px; overflow: hidden; }
	button { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 44px; height: 44px; min-height: 0; padding: 0; border: 0; }
	.icon { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
	.filled { fill: currentColor; stroke: none; }
	.play { border-radius: 50%; background: var(--color-accent); color: var(--color-on-accent); }
	.quiet { background: none; color: var(--color-secondary); }
	.quiet:hover, .count[aria-expanded='true'] { background: none; color: var(--color-accent); }
	.count { gap: 4px; width: auto; min-width: 44px; padding: 0 4px; font-size: var(--text-sm); }
	.what { display: grid; flex: 1; min-width: 0; color: inherit; line-height: 1.3; text-decoration: none; }
	:is(.what, .pick) > * { overflow: hidden; max-width: 100%; text-overflow: ellipsis; white-space: nowrap; }
	:is(.what, .pick) span, .time { color: var(--color-secondary); font-size: var(--text-xs); }
	.time { font-variant-numeric: tabular-nums; white-space: nowrap; }
	@media (max-width: 600px) {
		.of, .time:has(~ .count) { display: none; }
		.bar { gap: 4px; }
	}

	input { position: absolute; inset: auto 0 0; width: 100%; height: 16px; min-height: 0; margin: 0; padding: 0; border: 0; appearance: none; background: none; cursor: pointer; --line: linear-gradient(var(--color-accent) 0 0) 0 / calc(var(--part) * 100%) 100% no-repeat var(--color-muted); }
	/* One rule for each engine: a browser drops a rule with a name it does not know. */
	input::-webkit-slider-runnable-track { height: 4px; margin-top: 12px; background: var(--line); }
	input::-moz-range-track { height: 4px; background: var(--line); }
	input::-webkit-slider-thumb { width: 14px; height: 14px; margin-top: -5px; border-radius: 50%; appearance: none; background: var(--color-accent); opacity: 0; }
	input::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--color-accent); opacity: 0; }
	input:is(:hover, :focus-visible)::-webkit-slider-thumb { opacity: 1; }
	input:is(:hover, :focus-visible)::-moz-range-thumb { opacity: 1; }

	.next { max-height: 45vh; margin-bottom: var(--space-sm); padding: var(--space-sm) 8px; overflow: auto; }
	h2 { padding: 4px 8px; font-size: var(--text-md); }
	ol { margin: 0; padding: 0; list-style: none; }
	li { display: flex; align-items: center; }
	.pick { display: grid; flex: 1; justify-content: stretch; justify-items: start; min-width: 0; height: auto; min-height: 52px; padding: 4px 8px; border-radius: var(--radius-sm); background: none; color: var(--color-foreground); font-weight: 400; line-height: 1.3; text-align: start; }
	.pick:hover { background: var(--color-surface); color: var(--color-foreground); }

	.bubble { justify-self: end; width: 56px; height: 56px; border-radius: 50%; background: radial-gradient(closest-side, var(--color-background) 88%, transparent 89%), conic-gradient(var(--color-accent) calc(var(--part) * 1turn), var(--color-muted) 0); color: var(--color-accent); box-shadow: var(--shadow-lg); }
	.beat { display: flex; align-items: center; gap: 3px; height: 20px; }
	.beat i { width: 4px; height: 45%; border-radius: 2px; background: currentColor; }
	.beat i:nth-child(2) { height: 100%; }
	.on i { animation: beat 0.9s infinite alternate ease-in-out; }
	.on i:nth-child(2) { animation-delay: -0.45s; }
	@keyframes beat { from { height: 30%; } to { height: 100%; } }
	@media (prefers-reduced-motion: reduce) { .on i { animation: none; } }
</style>
