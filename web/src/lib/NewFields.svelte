<script lang="ts">
	import { page } from '$app/state'
	import { untrack } from 'svelte'
	import CopyTicks from './CopyTicks.svelte'
	import EventFields from './EventFields.svelte'
	import type { DraftPicture } from './drafts.ts'
	import type { When } from './events'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import { POST_TYPES, type TypeName } from './post-types.ts'
	import type { PictureLimits } from './types'

	// The fields of one type, for a form that posts to /new?/publish: the "New" window and the page /new. What was
	// written stays when the type changes. target: what it is about; only core knows its address, if it could read it.
	// kept: pictures and ticks of a draft to begin with. Its ticks are for one kind of boxes; those of the other kind are then empty, or
	// one could be ticked that was not. ticked: as in CopyTicks.svelte, of the boxes this type has.
	let { type, target = null, pictures = null, shown = true, busy = false, event = false, goes = '', describedby, kept, pictured, working = $bindable(0), ticked, title = $bindable(''), content = $bindable(''), when = $bindable() }: {
		type: TypeName
		target?: { post: string } | { card: string } | { url: string } | null
		pictures?: PictureLimits | null
		shown?: boolean // the editor measures itself, so it is made only while it can be seen
		busy?: boolean
		event?: boolean // the page it answers is an event (EventChoice.svelte)
		goes?: string // and what was chosen there
		describedby?: string
		kept?: { pictures: DraftPicture[]; copies: string[] | null }
		pictured?: (list: DraftPicture[]) => void
		working?: number
		ticked?: (list: string[] | null, byHand: boolean) => void
		title?: string
		content?: string
		when: When // of an event
	} = $props()
	const uid = $props.id()
	const t = $derived(POST_TYPES[type])
	// Mastodon and Bluesky get no likes, reposts, bookmarks and RSVPs.
	const rsvp = $derived(type === 'rsvp' || (type === 'reply' && event && goes !== ''))
	const copied = $derived(!t.about || (type === 'reply' && !rsvp) || type === 'quote')
	const takes = $derived(t.pictures && !rsvp)
	const limits = $derived(pictures ?? page.data?.me?.pictures ?? null)
	// The pictures as they are now, always in this one list: PictureFields begins with it again if `limits` was gone for a while.
	const chosen = untrack(() => [...(kept?.pictures ?? [])])
	const first = untrack(() => copied)
	const other = untrack(() => kept?.copies && [])
	const boxes: { copied: boolean; ticks: string[] | null }[] = [{ copied: true, ticks: null }, { copied: false, ticks: null }]
	const chose = (box: (typeof boxes)[0]) => (list: string[] | null, byHand: boolean) => {
		box.ticks = list
		if (box.copied === copied) ticked?.(list, byHand)
	}
	$effect(() => {
		const box = boxes.find((b) => b.copied === copied)!
		untrack(() => ticked?.(box.ticks, false))
	})
</script>

<input type="hidden" name="type" value={type} />
{#each Object.entries(target ?? {}) as [name, value] (name)}<input type="hidden" {name} {value} />{/each}
{#if type === 'reply' && event}<input type="hidden" name="event" value="1" />{/if}
{#if type === 'article' || type === 'event'}
	<div class="title">
		<label for="{uid}-title">{type === 'event' ? 'Name' : 'Title'}</label>
		<input id="{uid}-title" name="title" maxlength="1000" autocomplete="off" required bind:value={title} />
	</div>
{/if}
{#if type === 'event'}<EventFields bind:when />{/if}
<!-- One block for all types. What a type does not take stays there, out of sight and not sent: chosen pictures and
     ticks are the same as before when the type changes back. -->
<div class="fields" class:first={type === 'photo'} class:about={t.about}>
	<div class="words"><span id="{uid}-text" class="visually-hidden">Your text</span>{#if shown}<MarkdownComposer placeholder={rsvp ? 'say something with it, if you like' : t.placeholder} required={t.words && !(type === 'reply' && event)} {describedby} labelledby="{uid}-text" bind:value={content} />{/if}</div>
	{#if limits}<fieldset disabled={!takes} hidden={!takes}><PictureFields {limits} start={chosen} changed={(list) => { chosen.splice(0, chosen.length, ...list); pictured?.(list) }} bind:working /></fieldset>{/if}
</div>
<fieldset disabled={!copied} hidden={!copied}><CopyTicks start={first ? kept?.copies : other} changed={chose(boxes[0])} /></fieldset>
<fieldset disabled={copied} hidden={copied}><CopyTicks acts start={first ? other : kept?.copies} changed={chose(boxes[1])} /></fieldset>
<button disabled={busy}>{busy ? 'One moment…' : rsvp ? 'Send answer' : t.send}</button>

<style>
	.title { display: grid; gap: 6px; }
	.title label { font-size: var(--text-sm); font-weight: 700; }
	.title input { min-height: 48px; font-size: var(--text-md); font-weight: 700; }
	.fields { display: flex; flex: 1 0 auto; flex-direction: column; gap: var(--space-md); }
	.fields.first { flex-direction: column-reverse; justify-content: flex-end; }
	.words { display: flex; flex: 1 0 11rem; flex-direction: column; }
	.first .words { flex: 0 0 11rem; }
	/* With the card of a page above, the button must still be in sight. */
	@media (max-width: 767px) {
		.about { gap: var(--space-sm); }
		fieldset:not(:has(*)) { display: none; } /* no networks: its gap would stay */
		.about .words { flex: 0 0 7rem; }
		.about .words :global(.carta-input) { min-height: 3rem; } /* app.css gives it 7 */
	}
	fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
	button { align-self: start; }
</style>
