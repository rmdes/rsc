<script lang="ts">
	import type { WebsiteNote } from './website-login.ts'

	let { note }: { note: WebsiteNote | null | undefined } = $props()
</script>

{#if note}
	<p class="error" role="alert">
		{note.text}
		{#if note.indieKey}<a href="https://indiekey.id/docs" rel="noopener">IndieKey</a> gives a website one.{/if}
	</p>
{/if}
