// web/src/lib/paste.test.ts
import { expect, test } from 'vitest'
import { pasted } from './address.ts'

test('Paste takes the address out of what was copied, and says what is wrong', async () => {
	expect(await pasted(async () => 'Ice on the canals https://news.example/ice')).toEqual({ address: 'https://news.example/ice' })
	expect(await pasted(async () => 'only words')).toEqual({ problem: 'There is no web address in what you copied.' })
	expect(await pasted(async () => { throw new DOMException('no', 'NotAllowedError') })).toEqual({ problem: 'Your browser did not allow it. Hold your finger on the field and paste there.' })
})
