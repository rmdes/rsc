<script lang="ts">
	import { beforeNavigate } from '$app/navigation'
	import { leave, next, player, seek, setHost, size, started, stop, toggle, unqueue } from './player.svelte.ts'

	beforeNavigate(({ willUnload }) => { if (willUnload) return; leave(); player.list = false })
	const time = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(Math.floor(s % 60)).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}` }
	const part = $derived(player.length ? player.at / player.length : 0)
	// While something plays, a link to another site opens beside this one.
	const outside = (e: MouseEvent) => {
		const a = (e.target as Element | null)?.closest?.('a')
		if (player.now && player.playing && a && a.origin !== location.origin) { a.target = '_blank'; a.rel += ' noopener' }
	}
</script>

<svelte:document onplaycapture={started} onclickcapture={outside} />

<section class={['player', player.small && 'small', !(player.now && player.away) && 'off', player.now?.video && 'video']} aria-label="Now playing">
	<div class="screen" {@attach setHost}></div>
	{#if player.now && player.away}
		{#if player.small}
			<button class="bubble" style:--part={part} aria-label="Now playing: {player.now.title}. Open the player" onclick={() => size(false)}>
				<span class={['bars', player.playing && 'go']}><i></i><i></i><i></i></span>
			</button>
		{:else}
			{#if player.list}
				<div class="list">
					<h2>Up next</h2>
					<ol>
						{#each player.queue as t (t.src)}
							<li>
								<button class="pick" onclick={() => next(t.src)}><strong>{t.title}</strong><span>{t.who}{t.video ? ' · video' : ''}</span></button>
								<button class="quiet" aria-label="Remove {t.title}" onclick={() => unqueue(t.src)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
							</li>
						{/each}
					</ol>
				</div>
			{/if}
			<div class="bar">
				<button class="play" aria-label={player.playing ? 'Pause' : 'Play'} onclick={toggle}>
					<svg viewBox="0 0 24 24" aria-hidden="true">{#if player.playing}<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />{:else}<path d="M8 5v14l11-7z" />{/if}</svg>
				</button>
				<a class="what" href={player.now.href}><strong>{player.now.title}</strong><span>{player.now.who}</span></a>
				<span class="time">{time(player.at)}<span class="of">&nbsp;/ {time(player.length)}</span></span>
				{#if player.queue.length}
					<button class="quiet count" aria-expanded={player.list} aria-label="Up next: {player.queue.length}" onclick={() => (player.list = !player.list)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h13M3 12h9M3 18h9M16 12v8l6-4z" /></svg>{player.queue.length}</button>
				{/if}
				<button class="quiet" aria-label="Make it small" onclick={() => size(true)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>
				<button class="quiet" aria-label="Stop and close" onclick={stop}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
				<input type="range" min="0" max={player.length || 1} step="1" value={player.at} style:--part={part} aria-label="Position" oninput={(e) => seek(+e.currentTarget.value)} />
			</div>
		{/if}
	{/if}
</section>

<style>
	.player { position: fixed; z-index: 20; inset: auto 0 0; padding: 0 var(--space-sm) calc(var(--space-sm) + env(safe-area-inset-bottom)); display: grid; justify-items: center; pointer-events: none; }
	.off { display: none; }
	.player > * { pointer-events: auto; }
	.screen { display: none; }
	.video:not(.small) .screen { display: block; width: min(20rem, 72vw); margin: 0 0 var(--space-sm); justify-self: end; border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-lg); background: #000; }
	.screen :global(video) { display: block; width: 100%; height: auto; }
	.bar { position: relative; display: flex; align-items: center; gap: var(--space-sm); width: 100%; max-width: var(--column); min-height: 60px; padding: 6px 8px 8px; border-radius: var(--radius); background: var(--color-background); box-shadow: var(--shadow-lg); overflow: hidden; }
	button { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 44px; height: 44px; padding: 0; border: 0; }
	svg { width: 22px; height: 22px; }
	.play { border-radius: 50%; background: var(--color-accent); color: var(--color-on-accent); }
	.play path { fill: currentColor; }
	.quiet { background: none; color: var(--color-secondary); width: 40px; }
	.quiet path { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
	.what { flex: 1; min-width: 0; display: grid; color: inherit; text-decoration: none; line-height: 1.3; }
	.what > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.what span, .time { color: var(--color-secondary); font-size: var(--text-xs); }
	.count { width: auto; min-width: 44px; gap: 4px; padding: 0 4px; font-size: var(--text-sm); }
	.count[aria-expanded='true'] { color: var(--color-accent); }
	.list { width: 100%; max-width: var(--column); max-height: 45vh; overflow: auto; margin-bottom: var(--space-sm); padding: var(--space-sm) 8px; border-radius: var(--radius); background: var(--color-background); box-shadow: var(--shadow-lg); }
	.list h2 { padding: 4px 8px; font-size: var(--text-md); }
	.list ol { margin: 0; padding: 0; list-style: none; }
	.list li { display: flex; align-items: center; }
	.pick { flex: 1; min-width: 0; display: grid; justify-items: start; justify-content: stretch; height: auto; min-height: 52px; padding: 4px 8px; border-radius: var(--radius-sm); background: none; color: var(--color-foreground); font-weight: 400; text-align: start; line-height: 1.3; }
	.pick:hover { background: var(--color-surface); }
	.pick > * { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.pick span { color: var(--color-secondary); font-size: var(--text-xs); }
	.time { font-variant-numeric: tabular-nums; white-space: nowrap; }
	@media (max-width: 600px) { .of, .time:has(~ .count) { display: none; } }
	input { position: absolute; inset: auto 0 0; width: 100%; height: 14px; min-height: 0; margin: 0; padding: 0; border: 0; appearance: none; background: none; cursor: pointer; }
	input::-webkit-slider-runnable-track { height: 4px; margin-top: 10px; background: linear-gradient(var(--color-accent) 0 0) 0 / calc(var(--part) * 100%) 100% no-repeat var(--color-muted); }
	input::-webkit-slider-thumb { appearance: none; width: 14px; height: 14px; margin-top: -5px; opacity: 0; }
	input:is(:hover, :focus-visible)::-webkit-slider-thumb { opacity: 1; border-radius: 50%; background: var(--color-accent); }
	.bubble { justify-self: end; width: 56px; height: 56px; border-radius: 50%; color: var(--color-accent); background: radial-gradient(closest-side, var(--color-background) 88%, transparent 89%), conic-gradient(var(--color-accent) calc(var(--part) * 1turn), var(--color-muted) 0); box-shadow: var(--shadow-lg); }
	.bars { display: flex; align-items: center; gap: 3px; height: 20px; }
	.bars i { width: 4px; height: 45%; border-radius: 2px; background: currentColor; }
	.bars i:nth-child(2) { height: 100%; }
	.go i { animation: go 0.9s infinite alternate ease-in-out; }
	.go i:nth-child(2) { animation-delay: -0.45s; }
	@keyframes go { from { height: 30%; } to { height: 100%; } }
	@media (prefers-reduced-motion: reduce) { .go i { animation: none; } }
</style>
