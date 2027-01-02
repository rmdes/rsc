<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ClassValue } from 'svelte/elements'
	import type { TimelineEntry } from './types'
	import type { View } from './views'
	import { tick } from 'svelte'
	import { invalidateAll } from '$app/navigation'
	import { page } from '$app/state'
	import { drafts } from './drafts.svelte.ts'
	import { getWho } from './who.ts'
	import { aboutWords, cardPicture, excerpt, firstPicture, linkCard, pieces } from './excerpt'
	import { isWeb, linkText } from './link'
	import { isRead, markRead } from './read.svelte.ts'
	import { answeredPage, replyTarget } from './wedge'
	import { isWordless, saidOf } from './kinds'
	import { tagPath } from '@rsc/render/src/hashtags.ts'
	import { takesAnswers } from './events'
	import AboutCard from './AboutCard.svelte'
	import Answered from './Answered.svelte'
	import Byline from './Byline.svelte'
	import ActionBar from './ActionBar.svelte'
	import CopiesLine from './CopiesLine.svelte'
	import EditedMarker from './EditedMarker.svelte'
	import EventAnswers from './EventAnswers.svelte'
	import EventCard from './EventCard.svelte'
	import Icon from './Icon.svelte'
	import InlineEditor from './InlineEditor.svelte'
	import KindLine from './KindLine.svelte'
	import LinkCard from './LinkCard.svelte'
	import PageCard from './PageCard.svelte'
	import PostBody from './PostBody.svelte'
	import PostFrame from './PostFrame.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import RemovePost from './RemovePost.svelte'
	import ReplyTree from './ReplyTree.svelte'

	// One post, wherever it stands. `at`: in a list; the first of a conversation; below another
	// post; on the page of its author or feed, which names them above. `mf`: whether other sites read it as
	// a post of this page ('entry'), as a comment on it ('cite'), or not at all.
	let {
		post,
		at = 'river',
		view = 'full',
		mf = null,
		here = false,
		me = null,
		remove = null,
		removable = false,
		sub = false,
		replies = null,
		why = null,
		yours = false,
		written,
		notes,
		more: extra,
		children,
		class: cls
	}: {
		post: TimelineEntry
		at?: 'river' | 'page' | 'reply' | 'own'
		view?: View
		mf?: 'entry' | 'cite' | null
		here?: boolean // the post that was asked for
		me?: { user: { id: string }; isAdmin?: boolean } | null
		remove?: string | null // the action of a page that can remove posts
		removable?: boolean // its link card, see LinkCard.svelte
		sub?: boolean // below a heading of the page, so its title is one deeper
		replies?: { count: number; expanded: boolean; busy: boolean; toggle: () => void; reload?: () => void; thread?: TimelineEntry[] } | null
		why?: { text: string; isNew: boolean; tag?: string; does?: boolean } | null // does: it says what the post does
		yours?: boolean // what it likes or quotes is the reader's own post
		written?: Snippet
		notes?: Snippet
		more?: Snippet
		children?: Snippet
		class?: ClassValue
	} = $props()

	const remote = $derived(post.source === 'remote')
	const original = $derived(remote && isWeb(post.url) ? post.url : null)
	const href = $derived(`/post/${post.id}`)
	const key = $derived(`${at === 'reply' ? 'rt-' : ''}${post.id}`)
	const id = $derived(`${at === 'reply' ? 'rt-' : ''}by-${post.id}`)
	const answers = $derived(mf === 'entry' ? replyTarget(post) : null)
	const answered = $derived(answeredPage(post))
	// In a conversation the order says it, but for the post that was asked for; For you says it itself.
	const whom = $derived(written || answered || (at === 'reply' && !here) ? null : (post.answers ?? null))
	// Of another address than the in-reply-to, as an answer on Mastodon, name and words would be somebody else's.
	const cited = $derived(!!whom && !whom.gone && whom.address === answers)
	// In a list another site's post keeps its own address, which is the link to it below.
	const ours = $derived(mf !== null && !(at === 'river' && remote))
	const unread = $derived(!!post.unread && !isRead(post.id))
	// Its page here marks it itself, once it is shown.
	const opened = () => void (post.unread && markRead(post.id))
	const mine = $derived(post.source === 'local' && me?.user.id === post.author.id)
	// In a conversation everything answers something, and For you says why itself.
	const kind = $derived((at === 'page' && !here) || at === 'reply' || (why && post.postKind === 'reply') ? 'note' : (post.postKind ?? 'note'))
	const said = $derived(saidOf(kind, post.act))
	// Said above it already. But an answer to an event is one of four.
	const below = $derived(why?.does && kind !== 'rsvp' ? undefined : said)
	const about = $derived(post.act && !post.act.gone ? (post.act.item?.title ?? post.act.item?.text) || linkCard(post, page.data?.me)?.title || linkText(post.act.url ?? '') : null)
	const feed = $derived(remote ? (isWeb(post.author.feedUrl) ? post.author.feedUrl : null) : post.author.handle ? `/u/${post.author.handle}/feed.xml` : null)

	const cards = $derived(view === 'cards' || view === 'rich')
	const card = $derived(cards ? linkCard(post, page.data?.me) : null)
	let broken = $state<string[]>([])
	const loads = (src: string | null) => (src !== null && !broken.includes(src) ? src : null)
	const own = $derived(cards ? loads(firstPicture(post)) : null)
	// The post's own page says what the post says, so of its card only the picture is of use.
	const same = $derived(card?.kind === 'own' && !!post.title)
	// A card of only a picture stays a link. What was liked or bookmarked stays small.
	const picture = $derived(own ?? (same || (view === 'rich' && (!post.act || post.act.does === 'repost') && (card?.title || card?.summary)) ? loads(cardPicture(card)) : null))
	// The editor opens below the post, together with its replies. In cards there is no room for either.
	let writing = $state<'reply' | 'quote' | null>(null)
	let sent = $state<{ to: string } | { said: string; draft: string }>() // or it waits in Drafts
	let opener: Element | null = null
	let js = $state(false)
	$effect(() => void (js = true))
	// The post of a conversation page has the page's own form for replies, with the same draft.
	const who = getWho()
	const inPlace = $derived(!cards && at !== 'page' && !who().mustLogInToPost)
	function write(what: typeof writing) {
		const was = writing
		writing = was === what ? null : what
		sent = undefined
		if (writing) opener = document.activeElement
		else back()
		if (at !== 'reply' && replies && (was === 'reply' || writing === 'reply') && replies.expanded !== (writing === 'reply')) replies.toggle()
	}
	// The button that had the focus is gone with the editor.
	const back = () => tick().then(() => opener instanceof HTMLElement && opener.focus())
	function done(how: NonNullable<typeof sent>, kind = writing) {
		sent = how
		writing = null
		if (kind === 'reply' && 'to' in how) replies?.reload?.()
		back()
	}
	let copied = $state('')
	const copy = () => navigator.clipboard.writeText(original ?? new URL(href, location.href).href).then(() => (copied = 'Copied'), () => (copied = 'Your browser refused'))

	// The page a new post of one's own points to is read just after it was published. Its card comes without a reload.
	$effect(() => {
		if (!mine || post.title || post.linkCard || page.data?.me?.linkCards === false || (post.act ? post.act.item : !/<a href="https?:/.test(post.contentHtml ?? ''))) return
		const age = Date.now() - Date.parse(post.publishedAt)
		const next = [3000, 10_000].find((at) => at > age)
		if (next === undefined) return
		const timer = setTimeout(() => void invalidateAll(), next - age)
		return () => clearTimeout(timer)
	})

	const apart = $derived(post.tags?.filter((t) => !t.inText) ?? [])
	const whose = $derived(!post.tags?.length ? null : post.source === 'local' ? { name: post.author.displayName, query: `?author=${encodeURIComponent(post.author.handle)}` } : post.publisherId ? { name: post.author.displayName, query: `?publisher=${encodeURIComponent(post.publisherId)}` } : null)
	const titleName = $derived(['title', mf === 'entry' && 'p-name'])
</script>

{#snippet when()}
	{#if unread}<span class="dot"><span class="visually-hidden">unread</span></span>{/if}
	<a class={['permalink', ours && 'u-url']} id={at === 'own' ? id : undefined} {href}><RelativeTime datetime={post.publishedAt} published={mf !== null} /></a>
	<!-- Without words there is no history to look at. -->
	{#if !isWordless(post)}<EditedMarker {post} mf={mf === 'entry'} />{/if}
{/snippet}
{#snippet byline()}
	{#if at === 'own'}
		<div class="byline">
			<!-- The page names the author once, above; readers want it on every post. -->
			{#if mf}<a class="p-author h-card" href="/u/{post.author.handle}" hidden>{post.author.displayName}</a>{/if}
			{#if said}<KindLine {said} />{/if}
			<span class="when">{@render when()}</span>
		</div>
	{:else}
		<Byline author={post.author} publisherId={post.publisherId} source={at === 'reply' && remote && post.author.person?.profile?.startsWith('/') !== true ? 'web' : undefined} mf={mf !== null} {id} did={below ? did : undefined}>{@render when()}</Byline>
	{/if}
{/snippet}
{#snippet did()}{#if below}<KindLine said={below} />{/if}{/snippet}
{#snippet line()}
	{@const bare = !post.title && post.act && !post.act.words}
	{#if said}<span class="mark"><Icon name={said.icon} />{#if !bare}<span class="visually-hidden">{said.words}: </span>{/if}</span>{/if}
	{#if post.title}<span class={['headline', mf === 'entry' && 'p-name']}>{post.title}</span>
	{:else if said && bare}{said.of ?? said.words} {about ? `“${about}”` : 'a post that is no longer here'}
	{:else}{excerpt(post) || said?.words || why?.text}{/if}
{/snippet}
{#snippet title()}
	<svelte:element this={at === 'reply' || sub ? 'h3' : 'h2'} class={titleName}>{#if original}<a href={original} rel="noreferrer" onclick={opened} onauxclick={opened}>{post.title}</a>{:else if at === 'page' || here}{post.title}{:else}<a {href}>{post.title}</a>{/if}</svelte:element>
{/snippet}
{#snippet whatAbout()}<AboutCard {post} mf={mf === 'entry'} brief={cards || view === 'short'} bare={!own && picture !== null} {removable} {yours} />{/snippet}
{#snippet body()}
	{@render written?.()}
	{#if whom}<Answered answered={whom} start={whom.start} line={at === 'reply'} address={cited ? answers : null} />{/if}
	{#if answered}<PageCard url={answered} card={post.pageCard} mf={mf === 'entry'} said={kind === 'reply'} />{:else if answers && !cited}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
	{#if post.act?.does === 'reply'}{@render whatAbout()}{/if}
	{#if !post.act || post.act.words}<PostBody {post} mf={mf !== null} brief={cards} cut={view === 'short' ? href : null} first={kind === 'photo' || kind === 'video'} />{/if}
	{#if post.act}{#if post.act.does !== 'reply'}{@render whatAbout()}{/if}
	{:else if post.event}
		<EventCard event={post.event} title={post.title ?? post.linkCard?.title ?? 'Event'} href={original ?? href} site={original ? new URL(original).hostname.replace(/^www\./, '') : ''} mf={mf === 'entry'}>
			{#if takesAnswers(post.event)}
				<EventAnswers {post} list={here} />
				{#if here}<a class="calendar" href="{href}/event.ics" type="text/calendar" rel="nofollow" data-sveltekit-reload>Add to calendar</a>{/if}
			{/if}
		</EventCard>
	{:else if !same}<LinkCard {post} {removable} brief={cards || view === 'short'} bare={!own && picture !== null} said={!!whom && !post.inReplyToPostId} />{/if}
	{#if mf}{#each post.tags ?? [] as t (t.name)}<data class="p-category" value={t.name} hidden></data>{/each}{/if}
	<!-- What a feed sends apart from its text. -->
	{#if apart.length}<p class="tags" hidden={cards}>{#each apart as t (t.name)}<a href={tagPath(t.name)} rel="tag">#{t.name}</a>{' '}{/each}</p>{/if}
	<div hidden={cards}><CopiesLine {post} mf={mf !== null} /></div>
	{@render notes?.()}
{/snippet}
{#snippet actions()}
	<ActionBar
		{post}
		named={id}
		{replies}
		folds={at === 'reply'}
		reply={inPlace && !here ? () => write('reply') : undefined}
		quote={inPlace ? () => write('quote') : undefined}
		{writing}
	>
		{#snippet more()}
			{@render extra?.()}
			{#if original || feed || mine || remove || js}
				<button type="button" class="more" popovertarget="more-{key}" aria-label="More" aria-describedby={id}><Icon name="more" /></button>
				<div class="post-menu" id="more-{key}" popover>
					{#if original}<a class={at === 'river' && mf ? 'u-url' : undefined} href={original} rel="noreferrer" onclick={opened} onauxclick={opened}>Open on {new URL(original).hostname}</a>{/if}
					{#if js}<button type="button" onclick={copy}>{copied || 'Copy the link'}</button>{/if}
					{#if mine && !isWordless(post)}<a href="{href}/edit">Edit</a>{/if}
					{#if mine && post.event && !post.event.cancelled}<a href="{href}/cancel">Cancel the event</a>{/if}
					{#if feed}<a href={feed}>Feed of {post.author.displayName}</a>{/if}
					{#if page.data?.copies?.networks.some((n: { network: string }) => n.network === 'site')}<a href="/settings/networks#acts">Where your likes go</a>{/if}
					{#if remove}<RemovePost {post} {me} action={remove} />{/if}
					{#if remote && me?.isAdmin}<a href="/admin/items/{encodeURIComponent(post.id)}">Hide for everybody</a>{/if}
				</div>
			{/if}
		{/snippet}
	</ActionBar>
	{#if writing}
		{@const item = writing === 'quote' && isWordless(post) ? post.act?.item : null}
		<InlineEditor
			id={item?.id ?? post.id}
			kind={writing}
			words={item ? aboutWords(writing, item.author, item.title ?? item.text) : aboutWords(writing, post.author.displayName, post.title ?? excerpt(post))}
			sent={(to) => done({ to: writing === 'quote' ? to : '' })}
			waits={(said, draft) => done({ said, draft })}
			close={() => write(null)}
		/>
	{:else if sent && 'to' in sent}
		<p class="sent" role="status">Sent. {#if sent.to}<a href={sent.to}>Look at it</a>{/if}</p>
	{:else if sent && drafts.waits(sent.draft)}
		<p class="sent" role="status">{sent.said}</p>
	{/if}
{/snippet}

<PostFrame
	{view}
	author={post.author}
	datetime={post.publishedAt}
	why={here && at === 'reply' ? { text: 'You are here', isNew: false } : why}
	words={cards || view === 'list' ? pieces(post) : []}
	{href}
	{picture}
	{unread}
	unfolded={opened}
	gone={(src) => broken.push(src)}
	{line}
	{byline}
	title={post.title && !post.event ? title : undefined}
	{body}
	{actions}
	tagged={whose}
	class={[mf === 'entry' && (post.event && !post.act ? (here ? 'h-event' : 'h-entry h-event') : 'h-entry'), mf === 'cite' && 'u-comment h-cite', here && 'highlight', cls]}
>
	{#if replies?.thread && !cards}<ReplyTree thread={replies.thread} parentId={post.id} />{/if}
	{@render children?.()}
</PostFrame>

<style>
	.tags:not([hidden]) { display: flex; flex-wrap: wrap; gap: 0 14px; margin: 0; font-size: var(--text-sm); }
	.tags > :global(a) { padding-block: 6px; color: var(--color-secondary); text-decoration: none; overflow-wrap: anywhere; }
	.tags > :global(a:hover) { text-decoration: underline; }
	.calendar { display: inline-flex; align-items: center; min-height: 44px; margin: -12px 0 4px; padding: 0 var(--space-md); font-size: var(--text-sm); }
</style>
