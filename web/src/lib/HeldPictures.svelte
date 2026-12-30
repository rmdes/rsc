<script lang="ts">
	// Of a post that waits: as data: addresses, since they have no address of their own yet.
	let { pictures = [] }: { pictures?: { src: string; alt: string }[] } = $props()
</script>

{#if pictures.length}
	<ul>
		{#each pictures as p, i (i)}
			<li><img src={p.src} alt={p.alt} /><p class="field-hint">{p.alt ? `Description: ${p.alt}` : 'No description'}</p></li>
		{/each}
	</ul>
{/if}

<style>
	ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr)); gap: var(--space-sm); }
	li { min-width: 0; }
	img { max-width: 100%; max-height: 16rem; }
	p { overflow-wrap: anywhere; }
</style>
