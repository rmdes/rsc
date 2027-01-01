import { expect, test } from 'vitest'
import { isOpened } from './opened.ts'

const opened = (dest?: string, mode?: string) =>
	isOpened(new Request('http://x/', { headers: { ...(dest && { 'sec-fetch-dest': dest }), ...(mode && { 'sec-fetch-mode': mode }) } }))

test('somebody opened the page: as a document, through the service worker, or in an old browser', () => {
	expect([opened(), opened('document'), opened('empty', 'navigate')]).toEqual([true, true, true])
})

test('no picture, no frame, and no fetch of the worker on its own', () => {
	expect([opened('image'), opened('iframe', 'navigate'), opened('empty', 'cors')]).toEqual([false, false, false])
})
