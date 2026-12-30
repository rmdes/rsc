<script lang="ts">
	import AnswerActions from './AnswerActions.svelte'
	import NetworkAnswer from './NetworkAnswer.svelte'
	import Said from './Said.svelte'
	import { isWeb } from './link'
	import { NETWORK_NAMES, inOrder, isNetwork, named, type FromThere, type ThereSaid } from './networks.ts'

	// Below a post: what came back to its copies. Strangers' words, so no HTML, no markdown, and no
	// microformats, or another site would take them for its answers. `moderates`: who may remove things.
	let { from, postId, moderates = null, said = null }: { from: FromThere | null | undefined; postId: string; moderates?: 'member' | 'admin' | null; said?: ThereSaid | null } = $props()
	const networks = $derived(Object.keys(NETWORK_NAMES).filter(isNetwork).filter((n) => !from || [...from.lines, ...from.answers].some((x) => x.network === n)))
</script>

{#if from || said}
	<section id="there" aria-labelledby="there-h">
		<h2 id="there-h">From {named(networks.map((network) => ({ network })))}</h2>
		<Said answer={said} at="list" />
		{#each from?.lines ?? [] as { network, kind, count, people }}
			{@const rest = Math.max(0, count - people.length)}
			{#if people.length || rest}
				<p class="reply-context">
					{kind === 'like' ? 'Liked' : 'Shared'} on {NETWORK_NAMES[network]} by {#each people as { name, profile }, i}{i ? ', ' : ''}{#if isWeb(profile)}<a href={profile} rel="nofollow noopener">{name}</a>{:else}{name}{/if}{/each}{people.length ? (rest ? ` and ${rest} more` : '') : `${rest} ${rest === 1 ? 'person' : 'people'}`}
				</p>
			{/if}
		{/each}
		{#if from?.answers.length}
			<ul>
				{#each inOrder(from.answers) as { answer, level, parent } (answer.key)}
					<NetworkAnswer {answer} {postId} {level} {parent}>
						{#if moderates}<AnswerActions item={answer} verbs={['remove', 'block']} action="?/answer" admin={moderates === 'admin'} />{/if}
					</NetworkAnswer>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	section { border-top: 2px solid var(--color-divider); padding-block: var(--space-3) var(--space-md); }
	h2 { margin: 0 0 var(--space-sm); font-size: 1.25rem; }
	p { margin: 0; }
	ul { list-style: none; margin: 0; padding: 0; }
	ul :global(> .post) { padding: var(--space-3) 0; }
</style>
