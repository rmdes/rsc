<script lang="ts">
	// Of a post that waits. Only its author and the admins can load them.
	let { pictures = [] }: { pictures?: { id: string; alt: string }[] } = $props()
</script>

{#if pictures.length}
	<ul>
		{#each pictures as p (p.id)}
			<li><img src="/held-pictures/{p.id}.jpg" alt={p.alt} loading="lazy" /><p class="field-hint">{p.alt ? `Description: ${p.alt}` : 'No description'}</p></li>
		{/each}
	</ul>
{/if}

<style>
	ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr)); gap: var(--space-sm); }
	li { min-width: 0; }
	img { max-width: 100%; max-height: 16rem; }
	p { overflow-wrap: anywhere; }
</style>
