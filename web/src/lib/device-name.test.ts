import { expect, test } from 'vitest'
import { deviceName } from './device-name.ts'
import { qr } from './server/qr.ts'

test.each([
	['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', 'Chrome on Windows'],
	['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0', 'Edge on Windows'],
	['Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0', 'Firefox on Android'],
	['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
	['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
	['curl/8', ''], [null, '']
])('%s', (agent, name) => expect(deviceName(agent)).toBe(name))

// Read by OpenCV once, in every size (31 December 2026): this one stays as it was then.
test('the code to scan', async () => {
	const at = qr('https://rsc.example/settings/networks#add=ABCD2345')!
	expect(at.size).toBe(29)
	const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(at.path))).toString('hex').slice(0, 16)
	expect(hash).toMatchInlineSnapshot(`"cd608a64b25a87e6"`)
	expect(qr('x'.repeat(106))?.size).toBe(37)
	expect(qr('x'.repeat(107))).toBeNull()
})
