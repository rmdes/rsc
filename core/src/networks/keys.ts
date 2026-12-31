import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type { Network, Sealed } from './types.ts'

// The access keys of a connection are sealed with a key that is stored only sealed itself, with a cookie that
// only the member's browser has (spec 2026-12-30-other-networks §2, devices.ts): a stolen database opens nothing.
const ALGORITHM = 'aes-256-gcm'
const NONCE = 12
const TAG = 16
// device: the key that a member's devices share, for one of them. code: the same, on its way to a new one (devices.ts).
type Owner = { memberId: string; network: Network | 'device' | 'code' }

// Such a key, and the cookie's value: 32 random bytes as base64url.
export const isUnlock = (v: unknown): v is string => typeof v === 'string' && v.length === 43 && /^[\w-]+$/.test(v)

// The cookie is random, so it needs no salt. `use` keeps what is made from it apart.
function derive(unlock: string, ...use: string[]): Buffer {
  if (!isUnlock(unlock)) throw new Error('not an unlocking key')
  return Buffer.from(hkdfSync('sha256', unlock, '', JSON.stringify(use), 32))
}

// What the database knows a browser, or such a key, by.
export const browserOf = (unlock: string, memberId: string): string => derive(unlock, 'browser', memberId).toString('hex')

// nonce, tag, sealed text
export function seal(unlock: string, { memberId, network }: Owner, keys: Sealed): Buffer {
  const nonce = randomBytes(NONCE)
  const cipher = createCipheriv(ALGORITHM, derive(unlock, 'keys', memberId, network), nonce, { authTagLength: TAG })
  const text = Buffer.concat([cipher.update(JSON.stringify(keys), 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), text])
}

export function open(unlock: string, { memberId, network }: Owner, sealed: Buffer): Sealed | null {
  try {
    const decipher = createDecipheriv(ALGORITHM, derive(unlock, 'keys', memberId, network), sealed.subarray(0, NONCE), { authTagLength: TAG })
    decipher.setAuthTag(sealed.subarray(NONCE, NONCE + TAG))
    return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(NONCE + TAG)), decipher.final()]).toString('utf8')) as Sealed
  } catch {
    return null
  }
}
