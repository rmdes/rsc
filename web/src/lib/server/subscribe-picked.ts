import { createHash } from 'node:crypto'
import { subscribeToSource } from '#lib/api.ts'
import { reasonText } from '#lib/feed-reasons.ts'

// One command per address, from the form's id: sending the form twice does nothing twice,
// also when other boxes were ticked the second time.
const idFor = (commandId: string, url: string) => `${commandId.slice(0, 100)}:${createHash('sha256').update(url).digest('hex')}`

export interface Outcome { url: string; error: string | null; pending: boolean; sourceId?: string }

// The addresses somebody ticked in FeedChoices.svelte. RSC has just read them, so not again.
export async function subscribePicked(f: typeof fetch, urls: string[], commandId: string, channels?: string[]): Promise<Outcome[]> {
	const outcomes: Outcome[] = []
	for (const url of new Set(urls)) {
		try {
			const r = await subscribeToSource(f, { url, commandId: idFor(commandId, url), check: false, ...(channels?.length && { channels }) })
			outcomes.push(r.kind === 'answer'
				? { url, error: reasonText(r.answer.reason, r.answer.status), pending: false }
				: { url, error: null, pending: r.kind === 'pending', ...(r.kind === 'source' && { sourceId: r.sourceId }) })
		} catch (err) {
			outcomes.push({ url, error: err instanceof Error ? err.message : 'subscribe failed', pending: false })
		}
	}
	return outcomes
}

// What a FeedChoices form sends.
export const readPicked = (form: FormData) => ({
	urls: form.getAll('url').map((u) => String(u).trim()).filter(Boolean),
	commandId: String(form.get('commandId') ?? '') || crypto.randomUUID(),
	typed: String(form.get('typed') ?? ''),
	channels: form.getAll('channel').map(String).filter(Boolean)
})
