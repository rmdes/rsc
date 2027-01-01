<script lang="ts">
	import { page } from '$app/state'
	import { copyTicks } from './copy-ticks.svelte.ts'
	import { lastKnown } from './known.ts'
	import { NETWORK_NAMES, named } from './networks.ts'
	import type { CopyChoice, Network } from './networks.ts'

	// "Also post to", for the post of the surrounding form; read by lib/server/networks.ts. Boxes only for the
	// networks connected in this browser (routes/+layout.server.ts); for the others it says so. Plain boxes, also without JavaScript.
	// acts: for a like, repost or bookmark, which goes to the member's own website only, as they chose once.
	// copies: where the page's own data may be without them for a while. start, off, hand, changed: as in copy-ticks.svelte.ts.
	let { acts = false, copies, start, off = [], hand, changed }: { acts?: boolean; copies?: CopyChoice; start?: string[] | null; off?: string[]; hand?: (n: string, on: boolean) => void; changed?: (ticked: string[], byHand: boolean) => void } = $props()
	const uid = $props.id()
	const known = lastKnown<CopyChoice | undefined>()
	const before = $derived(known(page.data?.meUnknown, page.data?.copies))
	const all = $derived(copies ?? before)
	const choice = $derived.by(() => {
		if (!all || !acts) return all
		const site = all.networks.filter((n) => n.network === 'site')
		return site.length ? { ...all, networks: site.map((n) => ({ ...n, ticked: all.acts !== false })) } : undefined
	})
	const missing = $derived(((page.data?.me?.networks ?? []) as Network[])
		.filter((n) => (!acts || n === 'site') && !all?.networks.some((c) => c.network === n)).map((network) => ({ network })))
	const ticks = copyTicks(() => choice, uid, { start: () => start, off: () => off, hand: (...pressed) => hand?.(...pressed), changed: (...told) => changed?.(...told) })

	// Whoever sent the form empties it once the post is out (ComposerDialog.svelte).
	const watch = (el: HTMLElement) => {
		const form = el.closest('form')
		form?.addEventListener('reset', ticks.sent)
		return () => form?.removeEventListener('reset', ticks.sent)
	}
</script>

{#if choice}
	<div class="copies" role="group" aria-labelledby="{uid}-copies" {@attach watch}>
		<span class="name" id="{uid}-copies">Also post to</span>
		<!-- Made anew for each form: emptying one unticks boxes behind Svelte's back. -->
		{#key ticks.form}
			<input type="hidden" name="copies" value={ticks.form} />
			<input type="hidden" name="copiesFor" value={choice.member} />
			{#each choice.networks as { network, address } (network)}
				<label><input type="checkbox" name="copy" value={network} checked={ticks.on(network)} onchange={(e) => ticks.set(network, e.currentTarget.checked)} /> {network === 'site' ? address : NETWORK_NAMES[network]}</label>
			{/each}
		{/key}
		{#if !acts}<span class="public">Copies are public</span>{/if}
	</div>
{/if}
{#if missing.length}
	{@const names = named(missing)}
	<p class="missing">{names[0].toUpperCase() + names.slice(1)} {missing.length > 1 ? 'are' : 'is'} not connected on this device. <a href="/settings/networks">Connect here to post there too</a></p>
{/if}

<style>
	.copies { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-md); font-size: var(--text-sm); }
	.missing { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
	.missing a { display: inline-block; padding-block: 11px; }
	.name { font-weight: 700; }
	label { display: inline-flex; align-items: center; gap: var(--space-sm); min-height: 44px; cursor: pointer; }
	.public { color: var(--color-secondary); font-size: var(--text-xs); }
</style>
