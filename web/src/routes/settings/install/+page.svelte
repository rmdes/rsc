<script lang="ts">
	let { data } = $props()
</script>

<svelte:head><title>Install — {data.site.name}</title></svelte:head>

<h2>{data.site.name} on your phone</h2>
<p>Install this site like an app: with its own icon, and without the browser's bars. It comes from here, not from a store, and it is always up to date.</p>

<h3>Android</h3>
<ol>
	<li>Open this page in <strong>Chrome</strong>. Firefox, Edge and Opera only add a link that opens the browser.</li>
	<li>Press <strong>⋮</strong> at the top right, then <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li>
</ol>
<p>After that, {data.site.name} is also in the list when you share a page from another app. Hold its icon for a new note, a bookmark, or For you.</p>

<h3>iPhone</h3>
<ol>
	<li>Log in here first, in the browser you install from. The app takes your login along once, when you add it.</li>
	<li>Press <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</li>
</ol>
<p>If the app asks you to log in later, use your password: a login link from an email opens in the browser, not in the app. To share a page, copy its address and press <strong>Paste</strong> in New.</p>
