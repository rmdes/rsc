<script lang="ts">
	import { enhance } from '$app/forms'
	import { PALETTES } from '#lib/look.ts'
	import { TABS, TAB_LABELS, TAB_SUBTITLES } from '#lib/tabs.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Admin · Settings — RSC</title></svelte:head>

<h2>Settings</h2>

{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
{#if form?.saved}<p class="notice confirm" role="status">Saved.</p>{/if}

<!-- reset:false — default enhance resets the form on success, which blanks the
     uncontrolled inputs; Svelte then only re-populates fields whose value changed,
     leaving unedited fields empty (and a re-save would submit them as 0). -->
<form method="POST" action="?/save" use:enhance={() => async ({ update }) => update({ reset: false })}>
	<div class="field">
		<label for="max-subs">Max subscriptions per user</label>
		<input id="max-subs" name="maxSubsPerUser" type="number" min="0" required value={data.settings.maxSubsPerUser} />
		<p class="field-hint">Self-serve subscriptions (person + web feeds) each registered user may hold. Default 500. 0 disables subscribing entirely.</p>
	</div>
	<div class="field">
		<label for="max-remote-items">Max remote items per source</label>
		<input id="max-remote-items" name="maxRemoteItemsPerSource" type="number" min="0" required value={data.settings.maxRemoteItemsPerSource} />
		<p class="field-hint">Keeps only the N most recent items from each remote source, trimming older ones after each poll. 0 means unlimited (default) — local posts are never affected.</p>
	</div>
	<div class="field">
		<label for="max-remote-age">Max remote item age (days)</label>
		<input id="max-remote-age" name="maxRemoteItemAgeDays" type="number" min="0" required value={data.settings.maxRemoteItemAgeDays} />
		<p class="field-hint">Trims remote items older than this many days after each poll. 0 means unlimited (default) — local posts are never affected.</p>
	</div>
	<div class="field">
		<label for="feed-item-limit">Items per feed</label>
		<input id="feed-item-limit" name="feedItemLimit" type="number" min="1" required value={data.settings.feedItemLimit} />
		<p class="field-hint">How many items each RSS/JSON feed renders. Default 50.</p>
	</div>
	<div class="field">
		<label for="fetch-history">Keep fetch history for (days)</label>
		<input id="fetch-history" name="fetchHistoryDays" type="number" min="1" max="30" required value={data.settings.fetchHistoryDays} />
		<p class="field-hint">How far back a feed's run history goes, 1 to 30. Default 7. More makes deleting an instance slower. Posts are never affected.</p>
	</div>
	<h3>Who can take part</h3>
	<p class="field-hint">Turn these off to stop a spam attack. Existing accounts can always log in and post.</p>
	<!-- An unchecked box submits nothing, so this marks the form as carrying all three. -->
	<input type="hidden" name="switches" value="1" />
	<div class="field">
		<label class="switch"><input name="approvalRequired" type="checkbox" checked={data.settings.approvalRequired} /> New people need approval</label>
		<p class="field-hint">Posts from new accounts and guests stay hidden until you approve the person under Review. While this is off, whoever posts counts as approved.</p>
	</div>
	<div class="field">
		<label class="switch"><input name="guestPosting" type="checkbox" checked={data.settings.guestPosting} /> Guests can post</label>
		<p class="field-hint">Visitors without an account can write posts and replies. Limited to 5 per guest and 30 from all guests every 10 minutes.</p>
	</div>
	<div class="field">
		<label class="switch"><input name="registrationOpen" type="checkbox" checked={data.settings.registrationOpen} /> New accounts can register</label>
		<p class="field-hint">Covers email sign-up and first-time login links.</p>
	</div>
	<h3>Pictures in posts</h3>
	<p class="field-hint">For members, not for guests. A lower limit deletes nothing.</p>
	<div class="field">
		<label for="pictures-per-post">Pictures in one post</label>
		<input id="pictures-per-post" name="picturesPerPost" type="number" min="0" max="10" required value={data.settings.picturesPerPost} aria-describedby="pictures-per-post-hint" />
		<p class="field-hint" id="pictures-per-post-hint">0 to 10. Default 4. 0 turns pictures off for new posts.</p>
	</div>
	<div class="field">
		<label for="picture-max">Largest upload (MB)</label>
		<input id="picture-max" name="pictureMaxMb" type="number" min="1" max="10" required value={data.settings.pictureMaxMb} aria-describedby="picture-max-hint" />
		<p class="field-hint" id="picture-max-hint">1 to 10. Default 10. RSC keeps a smaller copy of each picture.</p>
	</div>
	<div class="field">
		<label for="picture-space">Space for each member (MB)</label>
		<input id="picture-space" name="pictureSpaceMb" type="number" min="1" max="100000" required value={data.settings.pictureSpaceMb} aria-describedby="picture-space-hint" />
		<p class="field-hint" id="picture-space-hint">Default 200, room for about 700 pictures. They are part of the database and its backups.</p>
	</div>
	<h3>Link cards</h3>
	<input type="hidden" name="linkCardsSwitch" value="1" />
	<div class="field">
		<label class="switch"><input name="linkCards" type="checkbox" checked={data.settings.linkCards} aria-describedby="link-cards-hint" /> Show link cards</label>
		<p class="field-hint" id="link-cards-hint">RSC reads the pages that posts link to and shows picture and first words below them. Off: nothing is read, and no card is shown.</p>
	</div>
	<h3>The site</h3>
	<p class="field-hint">The name stands at the top left of every page. All three are used in page titles and when a link to this site is shared. Leave a field blank to use the default.</p>
	<div class="field">
		<label for="site-name">Site name</label>
		<input id="site-name" name="siteName" maxlength="40" value={data.settings.site.name ?? ''} placeholder="RSC" />
	</div>
	<div class="field">
		<label for="site-description">Site description</label>
		<input id="site-description" name="siteDescription" maxlength="200" value={data.settings.site.description ?? ''} />
	</div>
	<div class="field">
		<label for="site-image">Preview image address</label>
		<input id="site-image" name="siteImageUrl" type="url" maxlength="2048" value={data.settings.site.imageUrl ?? ''} placeholder="https://…" aria-describedby="site-image-hint" />
		<p class="field-hint" id="site-image-hint">For pages that have no card of their own. Best at 1200 × 630 pixels.</p>
	</div>
	<div class="field">
		<label for="palette">Colours</label>
		<select id="palette" name="palette" value={data.settings.palette ?? 'rsc'} aria-describedby="palette-hint">
			{#each Object.entries(PALETTES) as [key, name] (key)}<option value={key}>{name}</option>{/each}
		</select>
		<p class="field-hint" id="palette-hint">For everybody who has not chosen their own in the menu.</p>
	</div>
	<h3>Timeline tabs</h3>
	<p class="field-hint">The name of each timeline tab, and the description that shows when pointing at it. Leave a field blank to use the default (shown as placeholder).</p>
	{#each TABS as key (key)}
		<div class="field">
			<label for="tab-label-{key}">{key} tab: name</label>
			<input
				id="tab-label-{key}"
				name="tab_label_{key}"
				maxlength="24"
				value={data.settings.tabLabels[key] ?? ''}
				placeholder={TAB_LABELS[key]}
			/>
		</div>
		<div class="field">
			<label for="tab-subtitle-{key}">{key} tab: description</label>
			<input
				id="tab-subtitle-{key}"
				name="tab_subtitle_{key}"
				maxlength="120"
				value={data.settings.tabSubtitles[key] ?? ''}
				placeholder={TAB_SUBTITLES[key]}
			/>
		</div>
	{/each}
	<button>Save</button>
</form>

<h3 id="icon">The icon on a phone</h3>
<p class="field-hint" id="icon-hint">For people who install this site on their phone. Square, best at 512 pixels or more, at most 10 MB. Phones cut the corners or make it round, so keep what matters in the middle.</p>
{#if form?.iconError}<p class="error" role="alert">{form.iconError}</p>{/if}
{#if form?.iconSaved}<p class="notice confirm" role="status">Saved. A phone that has the app already may keep the old icon until it is installed again.</p>{/if}
<p class="icons"><img class="round" src={data.appIcon} alt="The icon, round" width="72" height="72" /><img src={data.appIcon} alt="The icon, with rounded corners" width="72" height="72" /></p>
<form method="POST" action="?/icon#icon" enctype="multipart/form-data" class="field">
	<label for="icon-file">{data.settings.site.icon ? 'Another picture' : 'Picture'}</label>
	<input id="icon-file" name="icon" type="file" accept="image/jpeg,image/png,image/webp,image/gif" required aria-describedby="icon-hint" />
	<button>Save the icon</button>
</form>
{#if data.settings.site.icon}
	<form method="POST" action="?/removeIcon#icon">
		<details class="confirm-gate">
			<summary class="danger-link">Remove, and use RSC's own</summary>
			<p class="field-hint">Your picture is deleted. This can't be undone.</p>
			<button>Delete my icon</button>
		</details>
	</form>
{/if}

<nav class="settings-more" aria-label="More admin settings">
	<h3 class="label">More</h3>
	<ul>
		<li>
			<a href="/admin/api-keys">API keys</a>
			<p class="field-hint">Mint admin-tier keys for scripts managing this instance via <code>/admin-api/*</code>.</p>
		</li>
	</ul>
</nav>

<style>
	form {
		max-width: 24rem;
	}

	* + .field {
		margin-top: var(--space-md);
	}

	.switch {
		display: flex;
		align-items: center;
		gap: var(--space-xs);
	}

	.icons {
		display: flex;
		gap: var(--space-md);
	}

	.icons img {
		border-radius: 22%;
	}

	.icons .round {
		border-radius: 50%;
	}

	/* .field is a grid, which would stretch the button. */
	.field > button {
		justify-self: start;
		margin-top: var(--space-sm);
	}

	.field-hint + :is(.notice, .error) {
		margin-top: var(--space-3);
	}
</style>
