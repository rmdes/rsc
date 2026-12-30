<script lang="ts">
	import { enhance } from '$app/forms'
	import { confirmSubmit } from './confirm'
	import { AUDIT_CATEGORIES } from './logical-types'
	import type { TimelineEntry } from './types'

	let { post, me, action }: { post: TimelineEntry; me: { user: { id: string }; isAdmin?: boolean } | null | undefined; action: string } = $props()
</script>

{#if post.source === 'local' && post.author.id === me?.user.id}
	<!-- Author's own removal: core's DELETE /posts/:id takes no body. -->
	<form method="POST" {action} use:enhance={confirmSubmit('Remove this post? This can\'t be undone.')}>
		<input type="hidden" name="id" value={post.id} />
		<button class="danger-link" type="submit">Remove</button>
	</form>
{:else if post.source === 'local' && me?.isAdmin}
	<!-- Admin removing someone else's post: core's DELETE /admin/posts/:id
	     REQUIRES {category, note?} — same moderation-category pattern as
	     admin/items/[id]'s Hide/Restore forms. -->
	<form method="POST" {action} class="remove-admin" use:enhance={confirmSubmit('Remove this post? This can\'t be undone.')}>
		<input type="hidden" name="id" value={post.id} />
		<input type="hidden" name="asAdmin" value="1" />
		<label class="visually-hidden" for="remove-cat-{post.id}">Moderation category</label>
		<select id="remove-cat-{post.id}" name="category" required>
			{#each AUDIT_CATEGORIES as c (c)}<option value={c}>{c.replace(/_/g, ' ')}</option>{/each}
		</select>
		<label class="visually-hidden" for="remove-note-{post.id}">Note (optional)</label>
		<input id="remove-note-{post.id}" name="note" placeholder="note (optional)" />
		<button class="danger-link" type="submit">Remove</button>
	</form>
{/if}
