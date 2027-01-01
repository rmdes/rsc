<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { enhance } from '$app/forms'
	import { channelHref, opmlPath, type Channel } from '#lib/channels.ts'
	import Icon from '#lib/Icon.svelte'
	import ProfileTop from '#lib/ProfileTop.svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const channels = $derived(data.sorted?.channels ?? [])
	const own = $derived(channels.filter((c) => c.kind !== 'people'))
	const first = $derived(channels.find((c) => c.kind === 'feeds')?.name)
	const some = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
	function holds(c: Channel): string {
		const there = data.sorted?.follows.filter((f) => f.channels.includes(c.id)) ?? [], persons = there.filter((f) => f.isPerson).length, tags = there.filter((f) => f.kind === 'tag').length, rest = there.length - persons - tags
		return [rest && some(rest, 'feed', 'feeds'), persons && some(persons, 'person', 'people'), tags && some(tags, 'tag', 'tags')].filter(Boolean).join(', ') || 'empty'
	}
	let copied = $state('')
	async function copy(address: string) {
		await navigator.clipboard.writeText(address).then(() => (copied = address), () => {})
	}
</script>

<ProfileTop top={data.top} handle={data.handle} on="channels" title="Channels" isWaiting={data.me?.isWaiting} {form}>
	<p class="field-hint">Channels sort what you follow. Only you see them, unless you show one on your profile.</p>
	<ul class="followed">
		{#each channels as c (c.id)}
			{@const address = c.opml && `${data.origin}${opmlPath(data.handle, c.opml)}`}
			<li>
				<span class="name"><a href={channelHref(c.id)}><strong>{c.name}</strong></a>{#if c.isPublic}<span class="pub">on your profile</span>{/if}</span>
				<span class="holds">{holds(c)}</span>
				{#if c.kind !== 'people'}
					{@const i = own.indexOf(c)}
					<form method="POST" action="?/move" class="places">
						<input type="hidden" name="id" value={c.id} />
						<button name="to" value="up" disabled={i === 0} aria-label="Move {c.name} up">↑</button>
						<button name="to" value="down" disabled={i === own.length - 1} aria-label="Move {c.name} down">↓</button>
					</form>
				{/if}
				<button type="button" class="more" popovertarget="ch-{c.id}" aria-label="More about {c.name}"><Icon name="more" /></button>
				<div class="post-menu" id="ch-{c.id}" popover>
					{#if c.kind !== 'people'}
						<form method="POST" action="?/rename" class="part">
							<input type="hidden" name="id" value={c.id} />
							<label for="name-{c.id}">Name</label>
							<input id="name-{c.id}" name="name" value={c.name} maxlength="60" required />
							<button>Rename</button>
						</form>
					{/if}
					<div class="part">
						<strong>OPML feed</strong>
						{#if address}
							<code>{address}</code>
							<p class="field-hint">{c.isPublic ? 'Everybody finds it on your profile.' : 'Only who has the address can open it.'} Another reader that follows it gets every change of this channel.{#if data.me?.isWaiting}{' '}It works once you are approved.{/if}</p>
							<button type="button" class="outline" onclick={() => copy(address)}>{copied === address ? 'Copied' : 'Copy'}</button>
						{:else}<p class="field-hint">A list of what is in this channel, for other readers. They get every change.</p>{/if}
						<form method="POST" action="?/address" use:enhance>
							<input type="hidden" name="id" value={c.id} />
							<button class="outline">{address ? 'New address' : 'Make an address'}</button>
							{#if address}<p class="field-hint">The old one ends then.</p>{/if}
						</form>
					</div>
					{#if c.kind !== 'people'}
						<form method="POST" action="?/share" class="part" use:enhance={() => ({ update }) => update({ reset: false })}>
							<input type="hidden" name="id" value={c.id} />
							<label class="show"><input type="checkbox" name="on" value="1" checked={!!c.isPublic} onchange={(e) => e.currentTarget.form?.requestSubmit()} />Show on my profile</label>
							<p class="field-hint">{c.isPublic ? 'If you take it off, its address ends and it gets a new one.' : 'Everybody can then see this channel, its name and its feeds. The people in it are only in its OPML feed, and tags stay private.'}</p>
							<noscript><button>Save</button></noscript>
						</form>
					{/if}
					{#if c.kind === 'own'}
						<form method="POST" action="?/drop">
							<input type="hidden" name="id" value={c.id} />
							<details class="confirm-gate">
								<summary class="danger-link">Delete</summary>
								<p class="field-hint">You still follow everything. What is only in here moves to {first}.</p>
								<button aria-label="Confirm delete {c.name}">Confirm delete</button>
							</details>
						</form>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
	<form method="POST" action="?/channel" class="add-one">
		<label class="visually-hidden" for="new-channel">Name of a new channel</label>
		<input id="new-channel" name="name" placeholder="New channel" maxlength="60" required />
		<button>Add</button>
	</form>
</ProfileTop>

<style>
	li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto 44px; gap: 0 8px; align-items: center; min-height: 56px; border-bottom: 1px solid var(--color-border); }
	.name { overflow-wrap: anywhere; }
	.name a { display: inline-block; padding: 11px 0; color: inherit; text-decoration: none; }
	.name a:hover { text-decoration: underline; }
	.pub { display: inline-block; margin-left: 8px; padding: 2px 9px; border-radius: var(--radius-pill); background: var(--color-surface); color: var(--color-accent); font-size: var(--text-sm); }
	.holds { color: var(--color-secondary); font-size: var(--text-sm); text-align: end; }
	.places { display: flex; margin: 0; }
	.places button, .more { display: inline-flex; grid-column: 4; align-items: center; justify-content: center; width: 44px; min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-secondary); font-weight: 400; }
	.places button:disabled { opacity: 0.3; }
	.more :global(.icon) { stroke-width: 3.5; }
	.post-menu { width: 19rem; max-height: 80vh; overflow-y: auto; }
	.post-menu form { margin: 0; }
	.part { display: grid; justify-items: start; gap: 8px; padding: 8px 10px 12px; border-bottom: 1px solid var(--color-border); }
	.part > input { width: 100%; }
	.part .field-hint { margin: 0; padding: 0; }
	.part form { display: grid; justify-items: start; gap: 4px; }
	code { padding: 9px 10px; border-radius: var(--radius-sm); background: var(--color-surface); font-size: var(--text-sm); overflow-wrap: anywhere; }
	.show { display: flex; align-items: center; gap: 12px; min-height: 44px; margin: 0; font-weight: 400; }
	.show input { width: 20px; height: 20px; }
	@media (max-width: 480px) {
		li { grid-template-columns: minmax(0, 1fr) auto 44px; }
		.holds { grid-column: 1; grid-row: 2; margin-top: -8px; padding-bottom: 8px; text-align: start; }
		.places { grid-row: 1 / 3; grid-column: 2; }
		.more { grid-row: 1 / 3; grid-column: 3; }
	}
</style>
