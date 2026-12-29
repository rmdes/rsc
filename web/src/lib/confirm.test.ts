import { test, expect, vi } from 'vitest'

const { invalidateAll } = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => ({ invalidateAll }))
import { reloadAfter } from './confirm.ts'

test.each([[404, 1], [409, 1], [400, 0], [500, 0]])('a refusal with %s loads the page anew %s times, and is always shown', async (status, times) => {
	invalidateAll.mockClear()
	const update = vi.fn(async () => {})
	const after = await reloadAfter({} as never)
	await after!({ result: { type: 'failure', status }, update } as never)
	expect(invalidateAll).toHaveBeenCalledTimes(times)
	expect(update).toHaveBeenCalledOnce()
})
