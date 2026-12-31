<script lang="ts">
	import { tick } from 'svelte'
	import { pasted } from './address.ts'

	// Beside "Address of the page": what was copied goes in, and the page is read at once. `input`: the id of the field.
	let { input, set }: { input: string; set: (address: string) => void } = $props()
	let can = $state(false) // only by script, and not in every browser
	let problem = $state('')
	$effect(() => void (can = !!navigator.clipboard?.readText))
	async function paste() {
		problem = ''
		const got = await pasted(() => navigator.clipboard.readText())
		const field = document.getElementById(input) as HTMLInputElement | null
		if (!field) return // closed, or another type, while the browser asked
		if ('problem' in got) {
			problem = got.problem
			field.focus()
			field.addEventListener('input', () => (problem = ''), { once: true })
			return
		}
		set(got.address)
		await tick()
		// Not submit(): the form's own onsubmit takes the words along.
		field.form?.requestSubmit()
	}
</script>

{#if can}<button type="button" class="outline" onclick={paste}>Paste</button>{/if}
{#if problem}<p class="error" role="alert">{problem}</p>{/if}

<style>
	/* A line of its own below the field and its buttons, also where one stands after Paste. */
	p { order: 1; flex-basis: 100%; margin: 0; }
</style>
