<script lang="ts">
	import type { Snippet } from 'svelte'
	import { page } from '$app/state'
	import { ACTS, refusal, type ActName, type Numbers } from './acts'
	import { isWordless } from './kinds'
	import { replyToggleClick, replyToggleLabel } from './reply-toggle'
	import type { TimelineEntry } from './types'
	import Icon from './Icon.svelte'

	// Below every post: Reply, Repost, Quote, Like, Bookmark, and `more`. Below a like, bookmark or repost without
	// words they act on what that is about. Repost, Like and Bookmark are one form to /act, so they work without
	// JavaScript; with it nothing is loaded anew. `reply` and `quote`: what a press does here; without them the
	// links lead to the post. `folds`: replies that unfold by themselves, which then have a button of their own.
	let { post, named, replies = null, folds = false, reply, quote, writing = null, more }: {
		post: TimelineEntry
		named: string // the id of the author's name, or a reader of screens hears the same buttons again and again
		replies?: { count: number; expanded: boolean; busy: boolean; toggle: () => void } | null
		folds?: boolean
		reply?: () => void
		quote?: () => void
		writing?: 'reply' | 'quote' | null
		more?: Snippet
	} = $props()

	const me = $derived(page.data?.me)
	const who = $derived(!me ? 'visitor' : me.isAnonymous ? 'guest' : me.isWaiting ? 'waiting' : 'member')
	const bare = $derived(isWordless(post))
	// The post that Reply and Quote are about: none for a page elsewhere.
	const target = $derived(bare ? (post.act?.item?.id ?? null) : post.id)
	const href = $derived(`/post/${encodeURIComponent(target ?? '')}`)
	let left = $state(false) // the like that this card is was taken back
	const can = $derived(post.numbers !== null && !post.act?.gone && !left)

	let pressed = $state.raw<{ of: Numbers | null | undefined; now: Numbers }>()
	// What the page brings later is newer. Raw: a copy would never be the same numbers.
	const now = $derived<Numbers>(pressed && pressed.of === post.numbers ? pressed.now : (post.numbers ?? { reposts: 0, likes: 0, mine: null }))
	let under = $state<ActName[]>([]) // on their way
	let said = $state('')
	// Asked once, after the first press: does it go to the member's own website as well?
	let asked = $state<{ site: string; post: string }>()

	const NAMES: Record<ActName, string> = { repost: 'Repost', like: 'Like', bookmark: 'Bookmark (public)' }
	const count = (a: ActName) => (a === 'repost' ? now.reposts : a === 'like' ? now.likes : 0)
	const label = (a: ActName) => `${NAMES[a]}${count(a) ? `, ${count(a)}` : ''}`

	function changed(from: Numbers, a: ActName, id: string | null): Numbers {
		const by = Number(!!id) - Number(!!from.mine?.[a])
		return {
			written: from.written,
			reposts: Math.max(0, from.reposts + (a === 'repost' ? by : 0)),
			likes: Math.max(0, from.likes + (a === 'like' ? by : 0)),
			mine: { ...(from.mine ?? { repost: null, like: null, bookmark: null }), [a]: id }
		}
	}
	async function press(e: SubmitEvent) {
		e.preventDefault()
		const button = e.submitter as HTMLButtonElement
		const a = button.dataset.act as ActName
		if (under.includes(a)) return
		const mine = now.mine?.[a] ?? null
		const show = (id: string | null) => (pressed = { of: post.numbers, now: changed(now, a, id) })
		const body = new FormData(e.currentTarget as HTMLFormElement, button)
		under = [...under, a]
		said = ''
		show(mine ? null : '…') // at once; its id is not known yet
		try {
			const res = await fetch('/act', { method: 'POST', headers: { accept: 'application/json' }, body })
			const answer = (await res.json()) as { id?: string | null; ask?: string | null; error?: string }
			if (!res.ok) throw new Error(answer.error)
			show(mine ? null : (answer.id ?? null))
			said = `${NAMES[a]}: ${mine ? 'taken back' : 'done'}`
			asked = answer.ask && answer.id ? { site: answer.ask, post: answer.id } : undefined
			left ||= mine === post.id && !post.act?.item
		} catch (err) {
			show(mine)
			said = (err instanceof Error && !(err instanceof TypeError || err instanceof SyntaxError) && err.message) || refusal(undefined)
		} finally {
			under = under.filter((x) => x !== a)
		}
	}
	async function choose(yes: boolean) {
		const { site, post: about } = asked!
		asked = undefined
		const body = new FormData()
		body.set('site', yes ? 'yes' : 'no')
		body.set('about', about)
		const res = await fetch('/act', { method: 'POST', headers: { accept: 'application/json' }, body }).catch(() => null)
		said = !res?.ok ? refusal(res?.status) : yes ? `From now on also on ${site}` : 'Only here from now on'
	}
	const failed = $derived(said !== '' && !/: (done|taken back)$/.test(said))
</script>

<div class="actions">
	{#if replies && folds}
		<a href="/post/{encodeURIComponent(post.id)}" aria-expanded={replies.expanded} aria-describedby={named} aria-label={replyToggleLabel(replies.count, replies.expanded, replies.busy)} onclick={(e) => replyToggleClick(e, replies.busy, replies.toggle)}>
			<Icon name="replies" /><span aria-hidden="true">{replies.count}</span>
		</a>
	{/if}
	{#if target && !(bare && post.act?.gone)}
		{@const number = folds ? 0 : (replies?.count ?? 0)}
		<a
			href="{href}#reply"
			title="Reply"
			aria-describedby={named}
			aria-label={number ? `Reply, ${number} ${number === 1 ? 'reply' : 'replies'}` : 'Reply'}
			aria-expanded={reply && !bare ? writing === 'reply' : undefined}
			aria-busy={replies?.busy || undefined}
			onclick={(e) => reply && !bare && replyToggleClick(e, !!replies?.busy, reply)}
		><Icon name={folds ? 'reply' : 'replies'} />{#if number}<span aria-hidden="true">{number}</span>{/if}</a>
	{/if}
	{#if can}
		{#snippet mark(a: ActName)}<Icon name={a} />{#if count(a)}<span aria-hidden="true">{count(a)}</span>{/if}{/snippet}
		{#snippet button(a: ActName)}
			{#if who === 'member'}
				{@const mine = now.mine?.[a]}
				{#if mine && now.written?.includes(a)}
					<!-- It has words: they are taken back on its own page, not by one press. -->
					<a class="act on" data-act={a} href="/post/{encodeURIComponent(mine)}" title="{NAMES[a]}: yours, with your words" aria-label="{label(a)}: yours, with your words" aria-describedby={named}>{@render mark(a)}</a>
				{:else}<button class={['act', mine && 'on']} data-act={a} name={mine ? 'undo' : 'does'} value={mine || a} aria-pressed={!!mine} title={NAMES[a]} aria-label={label(a)} aria-describedby={named}>{@render mark(a)}</button>{/if}
			{:else if who === 'waiting'}
				<button type="button" popovertarget="wait-{post.id}" title={NAMES[a]} aria-label={label(a)} aria-describedby={named}>{@render mark(a)}</button>
			{:else}
				<a href={who === 'guest' ? '/register' : '/login'} title="{NAMES[a]}: {who === 'guest' ? 'register' : 'log in'} first" aria-label="{label(a)}: {who === 'guest' ? 'register' : 'log in'} first" aria-describedby={named}>{@render mark(a)}</a>
			{/if}
		{/snippet}
		<form method="POST" action="/act" onsubmit={press}>
			<!-- Not one's own like: taking it back would leave the other buttons without a post. -->
			<input type="hidden" name="post" value={target ?? post.id} />
			<input type="hidden" name="to" value={page.url.pathname + page.url.search} />
			{@render button('repost')}
			{#if target && who === 'member'}
				<a
					href="/quote?post={encodeURIComponent(target)}"
					title="Quote"
					aria-label="Quote"
					aria-describedby={named}
					aria-expanded={quote ? writing === 'quote' : undefined}
					onclick={(e) => quote && replyToggleClick(e, false, quote)}
				><Icon name="quote" /></a>
			{/if}
			{@render button('like')}
			{@render button('bookmark')}
		</form>
		{#if who === 'waiting'}<p class="post-menu" id="wait-{post.id}" popover>{refusal(403, 'waiting')}</p>{/if}
	{/if}
	{@render more?.()}
</div>
{#if asked}
	<div class="asked" role="group" aria-label="Your website">
		<span>Also on <strong>{asked.site}</strong>, from now on?</span>
		<button type="button" onclick={() => choose(true)}>Yes</button>
		<button type="button" class="outline" onclick={() => choose(false)}>Only here</button>
	</div>
{/if}
<p class={failed ? 'refused' : 'visually-hidden'} role="status">{said}</p>

<style>
	form { display: contents; }
	.on { color: var(--color-accent); font-weight: 700; }
	.on:is([data-act='like'], [data-act='bookmark']) :global(.icon) { fill: currentColor; }
	.asked { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm) var(--space-md); margin-top: var(--space-sm); padding: 10px var(--space-md); border-radius: var(--radius); background: var(--color-surface); font-size: var(--text-sm); }
	.asked button { min-height: 44px; }
	.refused { margin: 0; color: var(--color-destructive); font-size: var(--text-sm); }
	p.post-menu { padding: 12px var(--space-md); }
</style>
