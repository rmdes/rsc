import { test, expect } from 'vitest'
import { reasonFor, reasonForFailure } from '../src/domain/fetch-reason.ts'

const res = (status: number, headers: Record<string, string> = {}) => ({ status, headers: new Headers(headers) })

test.each<[string, ReturnType<typeof res>, string, string | null]>([
  ['Udemy', res(403, { 'cf-mitigated': 'challenge', server: 'cloudflare' }), 'Just a moment...', 'cloudflare'],
  ['a challenge with status 200', res(200, { 'cf-mitigated': 'challenge' }), '', 'cloudflare'],
  ['Cloudflare block page', res(403, { server: 'cloudflare' }), '<title>Attention Required! | Cloudflare</title>', 'cloudflare'],
  ['G2: DataDome behind Cloudflare', res(403, { server: 'cloudflare', 'x-datadome': 'protected' }), '{"url":"captcha"}', 'refused'],
  ['OpenAI: works behind Cloudflare', res(200, { server: 'cloudflare' }), '<rss/>', null],
  ['401', res(401), '', 'refused'], ['451', res(451), '', 'refused'],
  ['404', res(404), '', 'not_found'], ['410', res(410), '', 'not_found'],
  ['429', res(429), '', 'too_many'], ['500', res(500), '', 'site_error'], ['522', res(522, { server: 'cloudflare' }), '', 'site_error'],
])('%s', (_n, r, body, reason) => expect(reasonFor(r, body)).toBe(reason))

test('every guard gives the same reason', () => {
  for (const d of ['blocked callback host is private', 'blocked callback host does not resolve', 'blocked tombstoned']) expect(reasonForFailure(d)).toBe('unavailable')
  expect(reasonForFailure('too many redirects')).toBe('redirects')
  expect(reasonForFailure('ECONNRESET')).toBe('no_answer')
})
