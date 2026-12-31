import type { RequestEvent } from '@sveltejs/kit'
import { getNumbers } from '#lib/api.ts'
import type { TimelineEntry } from '#lib/types.ts'
import { fetcher } from './session.ts'

// The numbers at the buttons below these posts, and what the reader has pressed. null: nothing can be done with
// that post. Without an answer the posts stand without them.
export async function withNumbers<T extends TimelineEntry>(event: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>, entries: T[]): Promise<T[]> {
	const ids = [...new Set(entries.filter((e) => !e.placeholder).map((e) => e.id))].slice(0, 500)
	if (!ids.length) return entries
	const numbers = await getNumbers(fetcher(event), ids).catch(() => null)
	return numbers ? entries.map((e) => (ids.includes(e.id) ? { ...e, numbers: numbers[e.id] ?? null } : e)) : entries
}
