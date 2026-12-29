<script lang="ts">
	import type { ClassValue } from 'svelte/elements'
	import PersonCard from './PersonCard.svelte'

	// A member's name: a link to their profile. With JavaScript a small card opens on it.
	let { handle, class: cls, id }: { handle: string; class?: ClassValue; id?: string } = $props()
</script>

<PersonCard>{#snippet children(names)}<a class={cls} {id} href="/u/{encodeURIComponent(handle)}" {@attach names}>@{handle}</a>{/snippet}</PersonCard>
