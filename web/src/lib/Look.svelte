<script lang="ts">
	import { page } from '$app/state'
	import { barColours, LOOK_COOKIE, MODES, PALETTES, readLook, type Look } from './look'
	import { recall, remember } from './remember'

	// Light or dark, and the palette. The server puts them on <html> (hooks.server.ts).
	let chosen = $state<Look>()
	const look = $derived<Look>(chosen ?? page.data.look ?? readLook(undefined))
	// app.html may have carried an old choice over after the server drew the page.
	$effect(() => {
		chosen ??= readLook(recall(LOOK_COOKIE), look.palette)
	})
	const to = $derived(page.url.pathname + page.url.search)

	function choose(e: MouseEvent, part: Partial<Look>) {
		e.preventDefault()
		// From the cookie: another tab may have chosen since. A palette nobody chose stays the site's.
		const cookie = recall(LOOK_COOKIE)
		chosen = { ...readLook(cookie, look.palette), ...part }
		const own = part.palette ?? cookie?.split('.')[1] ?? ''
		remember(LOOK_COOKIE, `${chosen.mode}.${own}`)
		const { dataset } = document.documentElement
		dataset.palette = chosen.palette
		if (chosen.mode === 'auto') delete dataset.theme
		else dataset.theme = chosen.mode
		const bar = barColours(chosen)
		document.querySelectorAll('meta[name="theme-color"]').forEach((m, i) => m.setAttribute('content', bar[i]))
	}
	const each = <K extends string>(names: Record<K, string>) => Object.entries(names) as [K, string][]
</script>

<form method="POST" action="/look">
	<input type="hidden" name="to" value={to} />
	<h6 id="look-mode">Light or dark</h6>
	<div class="segments" role="group" aria-labelledby="look-mode">
		{#each each(MODES) as [mode, name] (mode)}
			<button name="mode" value={mode} aria-pressed={look.mode === mode} onclick={(e) => choose(e, { mode })}>{name}</button>
		{/each}
	</div>
	<h6 id="look-colours">Colours</h6>
	<div class="nav-menu-list" role="group" aria-labelledby="look-colours">
		{#each each(PALETTES) as [palette, name] (palette)}
			<button name="palette" value={palette} aria-pressed={look.palette === palette} onclick={(e) => choose(e, { palette })}>
				<span class="dots" data-palette={palette} aria-hidden="true"><i class="ground"></i><i class="tint"></i><i class="ink"></i><i class="accent"></i></span>{name}
			</button>
		{/each}
	</div>
</form>

<style>
	h6 { margin: var(--space-sm) 0 6px; }
	.segments button { flex: 1; }
	.nav-menu-list button[aria-pressed='true'] { background: var(--color-surface); font-weight: 700; }
	.dots { display: flex; }
	.dots i { width: 22px; height: 22px; border: 1px solid var(--color-secondary); border-radius: 50%; }
	.dots i + i { margin-left: -7px; }
	.ground { background: var(--color-background); }
	.tint { background: var(--color-surface); }
	.ink { background: var(--color-foreground); }
	.accent { background: var(--color-accent); }
</style>
