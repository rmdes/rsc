<script lang="ts">
	// In the account menu, on a phone, while RSC runs in a browser. It leads to the steps and never installs by itself: from Vivaldi and
	// others one gets only a shortcut, which looks the same but is missing when a page is shared. The steps say so first.
	let phone = $state(false)
	$effect(() => {
		const inApp = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
		phone = !inApp && matchMedia('(pointer: coarse) and (max-width: 767px)').matches
	})
</script>

{#if phone}<a href="/settings/install">Install RSC</a>{/if}
