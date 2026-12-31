<script lang="ts">
	// In the account menu, on a phone, while RSC runs in a browser. Where the browser offers to install (kept by app.html) it asks
	// at once; everywhere else this leads to the steps.
	let phone = $state(false)
	$effect(() => {
		const inApp = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
		phone = !inApp && matchMedia('(pointer: coarse) and (max-width: 767px)').matches
	})
	function install(e: MouseEvent & { currentTarget: HTMLElement }) {
		if (!window.rscInstall) return
		e.preventDefault()
		// An offer is good for one question. After a "no" this is the link to the steps again.
		void window.rscInstall.prompt().catch(() => {})
		window.rscInstall = null
		e.currentTarget.closest('details')?.removeAttribute('open') // the account menu, as after any link in it
	}
</script>

{#if phone}<a href="/settings/install" onclick={install}>Install RSC</a>{/if}
