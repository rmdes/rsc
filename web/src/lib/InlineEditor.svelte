<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto, invalidateAll } from '$app/navigation'
	import { page } from '$app/state'
	import { untrack } from 'svelte'
	import CopyTicks from './CopyTicks.svelte'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import { restoredText, saveDraft } from './draft'

	// A reply or a quote, written right below the post. The forms are those of the post's page and of /quote, and so
	// are the drafts.
	let { id, kind, sent, close }: { id: string; kind: 'reply' | 'quote'; sent: (href: string) => void; close: () => void } = $props()
	const key = $derived(`${kind}:${id}`)
	const pictures = $derived(page.data?.me?.pictures)
	const uid = $props.id()

	let content = $state('')
	let ready = $state(false)
	let busy = $state(false)
	let error = $state('')
	$effect(() => {
		content = restoredText(key, untrack(() => content), undefined)
		ready = true
	})
	$effect(() => {
		if (ready) saveDraft(key, { content })
	})
	const focus = (el: HTMLElement) => {
		el.focus({ preventScroll: true })
		el.scrollIntoView({ block: 'nearest' })
	}

	const submit: SubmitFunction = ({ cancel }) => {
		if (busy) return cancel()
		busy = true
		error = ''
		return async ({ result }) => {
			busy = false
			if (result.type !== 'redirect') {
				error = result.type === 'failure' && typeof result.data?.error === 'string' ? result.data.error : 'That did not work. Try again in a moment.'
				return
			}
			content = ''
			saveDraft(key, {})
			// It waits for review, or a copy did not go out: that page says so.
			if (/[?&](held|missed)=/.test(result.location)) return void (await goto(result.location))
			sent(result.location)
			await invalidateAll()
		}
	}
</script>

<section class="writing" aria-label={kind === 'reply' ? 'Your reply' : 'Your quote'} tabindex="-1" {@attach focus}>
	{#if error}<p id="{uid}-why" class="error" role="alert">{error}</p>{/if}
	<form method="POST" action={kind === 'reply' ? `/post/${encodeURIComponent(id)}?/reply` : `/quote?post=${encodeURIComponent(id)}`} class="composer" enctype={pictures ? 'multipart/form-data' : undefined} use:enhance={submit}>
		<MarkdownComposer placeholder={kind === 'reply' ? 'write a reply' : 'say something about it'} post={kind === 'reply' ? id : undefined} describedby={error ? `${uid}-why` : undefined} bind:value={content} />
		{#if pictures}<PictureFields limits={pictures} />{/if}
		<CopyTicks />
		<div class="end">
			<button disabled={busy}>{busy ? 'Sending…' : kind === 'reply' ? 'Reply' : 'Quote'}</button>
			<button type="button" class="outline" onclick={close}>Close</button>
		</div>
	</form>
</section>

<style>
	.writing { padding: var(--space-3) 0; outline-offset: 6px; }
	.writing:focus { outline: none; }
	.end { display: flex; flex-wrap: wrap; gap: var(--space-3); }
</style>
