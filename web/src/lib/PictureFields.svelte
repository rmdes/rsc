<script lang="ts">
	import { tick, untrack } from 'svelte'
	import type { DraftPicture } from './drafts.ts'
	import { shrink } from './shrink.ts'

	// Pictures for the post of the surrounding form, which must be multipart. Read by
	// lib/server/pictures.ts. Without JavaScript: one row for each picture. With it: one
	// button, and pictures can be pasted or dropped anywhere in the form.
	// start: the pictures of a draft. changed: with each one added, taken out or described.
	let { limits, had = [], start = [], changed, working = $bindable(0) }: {
		limits: { perPost: number; maxMb: number }
		had?: { id: string; src: string; alt: string }[] // of the post being edited
		start?: DraftPicture[]
		changed?: (list: DraftPicture[]) => void
		working?: number // pictures still being made smaller
	} = $props()

	const uid = $props.id()
	const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif'
	type Item = { key: number; id?: string; file?: File; src: string; alt: string }

	let js = $state(false)
	let next = 0
	let items = $state<Item[]>([])
	let said = $state('')
	let round = 0 // goes up when the form is emptied
	let root = $state<HTMLElement>()
	const room = $derived(Math.max(0, limits.perPost - items.length))
	// A draft may have more than this site allows: a share does not know it. Where pictures are off nothing is taken out of it.
	const most = untrack(() => Math.max(0, limits.perPost - had.length)), over = untrack(() => limits.perPost > 0 && start.length > most)
	const first = (): Item[] => [...had.map((h) => ({ key: next++, ...h })), ...(over ? start.slice(0, most) : start).map(({ file, name, alt }) => own(file instanceof File ? file : new File([file], name, { type: file.type }), alt))]
	const own = (file: File, alt = ''): Item => ({ key: next++, file, src: URL.createObjectURL(file), alt })
	const tell = () => changed?.(items.flatMap(({ file, alt }) => (file ? [{ file, name: file.name, alt }] : [])))
	const free = (list: Item[]) => list.forEach((i) => i.file && URL.revokeObjectURL(i.src))

	async function add(files: File[]) {
		const pictures = files.filter((f) => f.type.startsWith('image/'))
		if (pictures.length === 0) return
		said = pictures.length > room ? `At most ${limits.perPost} pictures in one post.` : ''
		const mine = round
		const chosen = pictures.slice(0, room)
		working += chosen.length
		for (const f of chosen) {
			const file = await shrink(f)
			if (mine !== round) return // they were for a post that is out
			working--
			if (file.size > limits.maxMb * 1024 * 1024) said = `${f.name} is too large: at most ${limits.maxMb} MB.`
			else if (items.length < limits.perPost) {
				items.push(own(file))
				tell()
			}
		}
	}
	function take(item: Item) {
		free([item])
		items = items.filter((i) => i.key !== item.key)
		said = 'Picture taken out.'
		tell()
	}

	$effect(() => {
		untrack(() => {
			items = first()
			if (!over) return
			said = `At most ${limits.perPost} pictures in one post.`
			tell()
		})
		js = true
		const form = root?.closest('form')
		if (!form) return
		const done = new AbortController()
		const { signal } = done
		// Text that comes with a picture (from a word processor) is pasted as always.
		form.addEventListener('paste', (e) => {
			const files = [...(e.clipboardData?.files ?? [])]
			if (files.length === 0 || e.clipboardData?.types.includes('text/plain')) return
			e.preventDefault()
			void add(files)
		}, { signal, capture: true })
		form.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }, { signal, capture: true })
		form.addEventListener('drop', (e) => {
			if (!e.dataTransfer?.files.length) return
			e.preventDefault()
			e.stopPropagation()
			void add([...e.dataTransfer.files])
		}, { signal, capture: true })
		// The post is out (ComposerDialog.svelte resets its form then).
		form.addEventListener('reset', () => { round++; working = 0; free(items); items = had.map((h) => ({ key: next++, ...h })); said = '' }, { signal })
		// Not without a picture that is still on its way in: sent as soon as it is there.
		form.addEventListener('submit', (e) => {
			if (working === 0) return
			e.preventDefault()
			e.stopImmediatePropagation()
			said = 'One moment, preparing your pictures…'
			const mine = round, by = e.submitter
			const again = setInterval(() => {
				if (working > 0 && !signal.aborted) return
				clearInterval(again)
				if (mine === round && !signal.aborted) tick().then(() => form.requestSubmit(by))
			}, 50)
		}, { signal, capture: true })
		return () => { round++; working = 0; done.abort(); free(untrack(() => items)) }
	})

	// A file chosen by script goes into an ordinary field, so the form is sent as any other.
	const holds = (file: File) => (input: HTMLInputElement) => {
		const list = new DataTransfer()
		list.items.add(file)
		input.files = list.files
	}
</script>

{#if limits.perPost || had.length}
<div class="pictures" bind:this={root}>
	<input type="hidden" name="pictures" value="1" />
	{#if js}
		{#if items.length}
			<ul>
				{#each items as item, n (item.key)}
					<li>
						<img src={item.src} alt="" width="92" height="72" />
						<div>
							{#if item.file}<input type="file" name="p{n}.file" hidden {@attach holds(item.file)} />{:else}<input type="hidden" name="p{n}.id" value={item.id} />{/if}
							<label for="{uid}-{item.key}">Describe picture {n + 1} for people who can't see it</label>
							<input id="{uid}-{item.key}" name="p{n}.alt" maxlength="1000" autocomplete="off" bind:value={item.alt} oninput={tell} />
							<button type="button" class="out" onclick={() => take(item)}>Take out<span class="visually-hidden"> picture {n + 1}</span></button>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
		{#if room}
			<label class="add">
				<input type="file" accept={ACCEPT} multiple class="visually-hidden" onchange={(e) => { void add([...(e.currentTarget.files ?? [])]); e.currentTarget.value = '' }} />
				Add pictures
			</label>
		{/if}
		<p class="field-hint" role="status">{said}</p>
	{:else}
		{#each had as h, n (h.id)}
			<div class="row">
				<img src={h.src} alt="" width="92" height="72" />
				<input type="hidden" name="p{n}.id" value={h.id} />
				<label for="{uid}-a{n}">Description</label>
				<input id="{uid}-a{n}" name="p{n}.alt" maxlength="1000" value={h.alt} />
				<label class="check"><input type="checkbox" name="p{n}.remove" /> Take this picture out</label>
			</div>
		{/each}
		{#if limits.perPost > had.length}<details>
			<summary>Add pictures</summary>
			<p class="field-hint">JPEG, PNG, WebP or GIF, at most {limits.maxMb} MB together.</p>
			{#each { length: Math.max(0, limits.perPost - had.length) }, i (i)}
				{@const n = had.length + i}
				<div class="row">
					<label for="{uid}-f{n}">Picture {n + 1}</label>
					<input id="{uid}-f{n}" type="file" name="p{n}.file" accept={ACCEPT} />
					<label for="{uid}-a{n}">Describe it for people who can't see it</label>
					<input id="{uid}-a{n}" name="p{n}.alt" maxlength="1000" />
				</div>
			{/each}
		</details>{/if}
	{/if}
</div>
{:else if start.length}<p class="field-hint" role="status">This site takes no pictures.</p>{/if}

<style>
	.pictures { display: grid; gap: var(--space-sm); min-width: 0; }
	ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-sm); }
	li { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: var(--space-3); align-items: start; border-top: 1px solid var(--color-border); padding-top: var(--space-sm); }
	li > div, .row { display: grid; gap: var(--space-xs); min-width: 0; }
	.row { border-top: 1px solid var(--color-border); padding: var(--space-sm) 0; }
	img { width: 92px; height: 72px; border-radius: var(--radius-sm); object-fit: cover; }
	label { font-size: var(--text-xs); }
	.check { display: flex; gap: var(--space-sm); align-items: center; min-height: 44px; }
	summary { min-height: 44px; align-content: center; cursor: pointer; font-size: var(--text-sm); }
	.add { position: relative; display: inline-flex; align-items: center; justify-self: start; min-height: 44px; padding: 0 var(--space-3); border-radius: var(--radius-pill); background: var(--color-surface); font-size: var(--text-sm); font-weight: 700; cursor: pointer; }
	.add:hover { background: var(--color-wash); }
	.add:focus-within { outline: 2px solid var(--color-accent); outline-offset: 2px; }
	.out { justify-self: start; min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-destructive); font-size: var(--text-xs); font-weight: 700; }
	.field-hint:empty { display: none; }
</style>
