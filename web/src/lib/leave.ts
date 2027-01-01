import { within } from '../service-worker/rules.ts'
import { drafts } from './drafts.svelte.ts'

// Logging out and switching: what the device keeps goes first, then the form (spec 2027-01-01-offline §1, §3).
export const question = (count: number): string => `Your ${count === 1 ? 'draft' : `${count} drafts`} on this device will be deleted.`

// By the worker, which may be writing a page of this member just now; from here it could land after the deleting.
async function forgetPages() {
	const worker = (await navigator.serviceWorker?.getRegistration())?.active
	if (!worker) return // then nothing was kept
	await new Promise((done) => {
		const { port1, port2 } = new MessageChannel()
		port1.onmessage = done
		worker.postMessage({ leaves: Date.now() }, [port2])
	})
}

let going = false
// whose: the members whose drafts go too, after a question; none when switching. Whatever fails or hangs, the form is sent
// after two seconds. Drafts that could not be counted stay: nobody was asked.
export async function leave(e: SubmitEvent, whose: string[] | 'all' = []): Promise<void> {
	e.preventDefault()
	if (going) return
	going = true
	try {
		const form = e.currentTarget as HTMLFormElement
		const asked = whose.length ? ((await within(drafts.of(whose))) ?? []) : [] // only these: another tab may begin one meanwhile
		if (asked.length && !confirm(question(asked.length))) return
		await Promise.all([within(forgetPages()), asked.length && within(drafts.forget(asked))])
		form.submit()
	} finally {
		going = false
	}
}
