import { error } from '@sveltejs/kit'
import { getAllAnswers } from '#lib/api.ts'
import { liftBlock, onAnswer } from '#lib/server/networks.ts'
import { fetcher } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async (event) => {
	const before = event.url.searchParams.get('before')
	const found = await getAllAnswers(fetcher(event), before).catch(() => error(503, "Can't load this page right now — try again shortly."))
	return { ...found, before }
}

export const actions = { answer: onAnswer, lift: liftBlock(true) } satisfies Actions
