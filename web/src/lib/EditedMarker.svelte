<script lang="ts">
	let { post, mf = false }: { post: { id: string; editedAt?: string | null }; mf?: boolean } = $props()
</script>

{#if post.editedAt}<a class="edited" href="/post/{post.id}/history" title={post.editedAt}>{#if mf}<time class="dt-updated" datetime={post.editedAt}>edited</time>{:else}edited{/if}</a>{/if}
