import { test, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { browserOf, isUnlock, open, seal } from '../src/networks/keys.ts'

const unlock = randomBytes(32).toString('base64url')
const other = randomBytes(32).toString('base64url')
const ann = { memberId: 'ann', network: 'mastodon' as const }
const keys = { token: 'tok-1', clientId: 'c', nested: { a: [1, 'ü'] } }

test('an unlocking key is 32 bytes as base64url and nothing else', () => {
  expect(isUnlock(unlock)).toBe(true)
  for (const v of [undefined, null, 1, '', 'a', unlock.slice(1), unlock + 'a', unlock.slice(1) + '=', unlock.slice(1) + ' ', unlock + '\n', [unlock]]) expect(isUnlock(v)).toBe(false)
})

test('what is sealed opens again with the same cookie, member and network', () => {
  const sealed = seal(unlock, ann, keys)
  expect(open(unlock, ann, sealed)).toEqual(keys)
  expect(sealed.includes('tok-1')).toBe(false)
})

test('another cookie, member or network opens nothing', () => {
  const sealed = seal(unlock, ann, keys)
  expect(open(other, ann, sealed)).toBeNull()
  expect(open('', ann, sealed)).toBeNull()
  expect(open(unlock, { ...ann, memberId: 'bob' }, sealed)).toBeNull()
  expect(open(unlock, { ...ann, network: 'bluesky' }, sealed)).toBeNull()
})

test('any changed byte, a cut or an empty value opens nothing', () => {
  const sealed = seal(unlock, ann, keys)
  for (let i = 0; i < sealed.length; i++) {
    const changed = Buffer.from(sealed)
    changed[i] ^= 1
    expect(open(unlock, ann, changed)).toBeNull()
  }
  for (let n = 0; n < sealed.length; n++) expect(open(unlock, ann, sealed.subarray(0, n))).toBeNull()
})

test('each sealing has a nonce of its own', () => {
  const nonces = Array.from({ length: 100 }, () => seal(unlock, ann, keys).subarray(0, 12).toString('hex'))
  expect(new Set(nonces).size).toBe(100)
})

test('nothing is sealed with a key that is none, and the error does not show it', () => {
  expect(() => seal('', ann, keys)).toThrow()
  expect(() => seal('not-a-real-one', ann, keys)).toThrow(/^(?!.*not-a-real-one)/)
})

test('a browser is known by a hash of cookie and member', () => {
  expect(browserOf(unlock, 'ann')).toBe(browserOf(unlock, 'ann'))
  expect(browserOf(unlock, 'ann')).not.toBe(browserOf(unlock, 'bob'))
  expect(browserOf(unlock, 'ann')).not.toBe(browserOf(other, 'ann'))
  expect(browserOf(unlock, 'ann')).not.toContain(unlock)
})
