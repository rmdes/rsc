<script lang="ts">
	import { refusal } from './acts'

	// Asked once, after the first like, repost, bookmark or answer to an event: do these go to the member's own website too?
	let { site, post, done }: { site: string; post: string; done: (words: string) => void } = $props()

	async function choose(yes: boolean) {
		const name = site, body = new FormData()
		body.set('site', yes ? 'yes' : 'no')
		body.set('about', post)
		done('') // the question goes, and with it what it was given
		const res = await fetch('/act', { method: 'POST', headers: { accept: 'application/json' }, body }).catch(() => null)
		done(!res?.ok ? refusal(res?.status) : yes ? `From now on also on ${name}` : 'Only here from now on')
	}
</script>

<div class="asked" role="group" aria-label="Your website">
	<span>Also on <strong>{site}</strong>, from now on?</span>
	<button type="button" onclick={() => choose(true)}>Yes</button>
	<button type="button" class="outline" onclick={() => choose(false)}>Only here</button>
</div>

<style>
	.asked { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm) var(--space-md); margin-top: var(--space-sm); padding: 10px var(--space-md); border-radius: var(--radius); background: var(--color-surface); font-size: var(--text-sm); }
	.asked button { min-height: 44px; }
</style>
