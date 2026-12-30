import { test, expect, vi } from 'vitest'

const { invalidateAll } = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => ({ invalidateAll }))
import { confirmSubmit, reloadAfter } from './confirm.ts'

test.each([[404, 1], [409, 1], [400, 0], [500, 0]])('a refusal with %s loads the page anew %s times, and is always shown', async (status, times) => {
	invalidateAll.mockClear()
	const update = vi.fn(async () => {})
	const after = await reloadAfter({} as never)
	await after!({ result: { type: 'failure', status }, update } as never)
	expect(invalidateAll).toHaveBeenCalledTimes(times)
	expect(update).toHaveBeenCalledOnce()
})

test('a question can be followed by a reload; "no" sends nothing', async () => {
	invalidateAll.mockClear()
	const update = vi.fn(async () => {}), cancel = vi.fn()
	const gone = { result: { type: 'failure', status: 404 }, update } as never
	vi.stubGlobal('confirm', () => true)
	await (await confirmSubmit('Sure?')({ cancel } as never))!(gone)
	expect(invalidateAll).not.toHaveBeenCalled()
	await (await confirmSubmit('Sure?', reloadAfter)({ cancel } as never))!(gone)
	expect(invalidateAll).toHaveBeenCalledOnce()
	expect(update).toHaveBeenCalledTimes(2)
	expect(cancel).not.toHaveBeenCalled()
	vi.stubGlobal('confirm', () => false)
	await confirmSubmit('Sure?', reloadAfter)({ cancel } as never)
	expect(cancel).toHaveBeenCalledOnce()
	vi.unstubAllGlobals()
})
