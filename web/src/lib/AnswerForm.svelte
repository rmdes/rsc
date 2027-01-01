<script lang="ts">
	import { invalidateAll } from '$app/navigation'
	import { tick, untrack, type Snippet } from 'svelte'
	import CopyTicks from './CopyTicks.svelte'
	import { WHO, besideNew, drafts, keepDraft, type Outcome } from './drafts.svelte.ts'
	import { lacks } from './composer.svelte.ts'
	import { newDraft, restoredText, type DraftPicture } from './drafts.ts'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import { getWho } from './who.ts'

	// A reply to a post here or a quote of it: below the post (InlineEditor.svelte) and on its page. It is kept in Drafts and
	// goes out from there; the action is for who has no JavaScript. One form is for one post: key it by `kind` and `id`.
	// answers, answerThere: what the reply answers on other sites. refused: a text that came back without JavaScript.
	// done: it is out, or waits under this id.
	let { id, kind, action, words, answers, answerThere, refused, done, above, beside }: {
		id: string
		kind: 'reply' | 'quote'
		action: string
		words?: string
		answers?: string
		answerThere?: string
		refused?: string
		done: (out: Exclude<Outcome, { why: string }>, draft: string) => void
		above?: Snippet
		beside?: Snippet
	} = $props()

	const uid = $props.id()
	const who = getWho()
	const me = $derived(who().me)
	const unknown = $derived(!!who().unknown) // by itself: each time the page loads its data, who() is another object
	const limits = $derived(me?.pictures)
	let content = $state(untrack(() => refused) ?? '')
	let error = $state(''), had = $state('') // had: where that leads
	let sending = $state(false)
	let form = $state<HTMLFormElement>()

	const keep = keepDraft(() => ({ type: kind, content, copies, about: { post: id, answers, answerThere, words } }))
	let pictures: DraftPicture[] = []
	function pictured(list: DraftPicture[]) {
		pictures = list
		keep.soon(list)
	}
	let copies = $state.raw<string[] | null>(null)
	let chosen = false // by hand, before the draft was there
	function ticked(list: string[], byHand: boolean) {
		copies = list
		if (byHand) chosen = true
		else keep.known({ copies: list })
	}
	// What the fields begin with, whenever they are made.
	const kept = { get pictures() { return pictures }, get copies() { return copies } }
	let round = $state(0) // the pictures and ticks are made anew for a draft that has some

	let gone = false
	let back = untrack(() => refused) ?? null
	const fresh = () => newDraft(me && !me.isAnonymous ? me.user.id : '', { type: kind, about: { post: id } })
	async function open() {
		const { draft, pictures: list } = await drafts.openFor(fresh().member, kind, { post: id, answers, answerThere })
		if (gone) return
		const now = content, all = [...list, ...pictures], own = pictures.length > 0
		content = draft.content
		if (!chosen && draft.copies) ({ copies } = draft)
		error ||= draft.why ?? '' // why it did not go out the last time
		had ||= draft.link ?? ''
		keep.begin(draft)
		content = restoredText(now, draft.content, back ?? undefined) // what was typed meanwhile is an edit
		pictures = all
		if (own) keep.soon(all)
		if (list.length || (draft.copies && !chosen)) round++
	}
	function clear() {
		keep.flush()
		pictures = []
		content = error = had = ''
		copies = back = null
		chosen = false
		round++
	}
	besideNew(keep, clear, () => (opened = open()), () => !content.trim() && !pictures.length)
	let opened: Promise<void>
	$effect(() => {
		if (!unknown) opened = untrack(open)
	})
	$effect(() => () => {
		gone = true
		keep.flush()
	})

	function say(why: string) {
		error = why
		void tick().then(() => document.getElementById(`${uid}-why`)?.focus())
	}
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (sending) return // a double tap would publish twice
		error = had = drafts.note = ''
		drafts.went = [] // the line on top would speak of another post
		if (unknown) return say(WHO)
		sending = true
		try {
			await opened
			const missing = lacks({ type: kind, title: '', content, goes: '', event: false, pictures: 0 }), { id: draft = '' } = keep.draft ?? {}
			if (missing || !draft) return say(missing)
			const out = await keep.send(pictures)
			if (gone) {
				drafts.say(out)
				if ('sent' in out) await invalidateAll()
			} else if ('why' in out) {
				had = out.link ?? ''
				say(out.why)
				// What it answers is no longer shown: the thread is read anew, which leaves the ordinary form.
				const about = keep.draft?.about
				if ((answers && !about?.answers) || (answerThere && !about?.answerThere)) await invalidateAll()
			} else {
				form?.reset() // the pictures too
				content = ''
				pictures = []
				keep.begin(fresh())
				done(out, draft)
			}
		} finally {
			sending = false
		}
	}
</script>

{#if error}<p id="{uid}-why" class="error" role="alert" tabindex="-1">{error}{#if had}{' '}<a href={had}>Look at it</a>{/if}</p>{/if}
<form method="POST" {action} class="composer" enctype={limits ? 'multipart/form-data' : undefined} data-waits bind:this={form} onsubmit={submit}>
	{@render above?.()}
	{#if answers}<input type="hidden" name="answers" value={answers} />{/if}
	{#if answerThere}<input type="hidden" name="answerThere" value={answerThere} />{/if}
	<div class="rests" inert={sending} aria-busy={sending}>
		<MarkdownComposer placeholder={kind === 'reply' ? 'write a reply' : 'say something about it'} post={kind === 'reply' ? id : undefined} describedby={error ? `${uid}-why` : undefined} bind:value={content} />
		{#key round}
			{#if limits}<PictureFields {limits} start={kept.pictures} changed={pictured} />{/if}
			<CopyTicks start={kept.copies} changed={ticked} />
		{/key}
	</div>
	<div class="end">
		<button disabled={sending}>{sending ? 'Sending…' : kind === 'reply' ? 'Reply' : 'Quote'}</button>
		{@render beside?.()}
	</div>
</form>

<style>
	.rests { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
	.end { display: flex; flex-wrap: wrap; gap: var(--space-3); }
</style>
