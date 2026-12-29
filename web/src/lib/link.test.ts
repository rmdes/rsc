import { test, expect } from 'vitest'
import { isWeb, linkText, shortLink } from './link.ts'

test('a link shows as host and path, the host in ASCII, the rest left out', () => {
	expect(linkText('https://ann.example/')).toBe('ann.example')
	expect(linkText('https://bücher.example:8080/ann?a=1#b')).toBe('xn--bcher-kva.example:8080/ann')
	expect(linkText('not a link')).toBe('not a link')
})

test('only web addresses are links', () => {
	expect(['https://a.example', 'http://a.example', 'javascript:alert(1)', 'nope', '', null, undefined].map(isWeb)).toEqual([true, true, false, false, false, false, false])
})

test('a short link cuts a long path, never the host', () => {
	const host = `${'long-'.repeat(20)}host.example`
	expect(shortLink(`https://${host}/`)).toBe(host)
	expect(shortLink(`https://${host}/${'a'.repeat(24)}`)).toBe(`${host}/${'a'.repeat(24)}`)
	expect(shortLink(`https://${host}/${'a'.repeat(2000)}`)).toBe(`${host}/${'a'.repeat(24)}…`)
})
