export type BanKind = 'email' | 'domain'

const GMAIL = new Set(['gmail.com', 'googlemail.com'])
// Banning one of these would close registration to a large part of everyone, so the
// one-click checkbox is not offered. The Bans page still allows it.
const LARGE_PROVIDER = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|pm)\.[a-z]{2,3}(?:\.[a-z]{2})?$/

function split(email: string): [string, string] {
  const at = email.lastIndexOf('@')
  return [email.slice(0, at), email.slice(at + 1)]
}

// One mailbox, one spelling: lower case, no +tag, and for Gmail no dots.
export function normalizeEmail(email: string): string {
  const [local, domain] = split(email.trim().toLowerCase())
  const base = local.split('+')[0]
  return GMAIL.has(domain) ? `${base.replaceAll('.', '')}@gmail.com` : `${base}@${domain}`
}

export function normalizeDomain(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^@/, '')
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(d) ? d : null
}

export function bannableDomain(email: string): string | null {
  const domain = split(email.toLowerCase())[1]
  return LARGE_PROVIDER.test(domain) ? null : domain
}

export function banMatches(kind: BanKind, value: string, email: string): boolean {
  if (kind === 'email') return normalizeEmail(email) === value
  const domain = split(email.trim().toLowerCase())[1]
  return domain === value || domain.endsWith(`.${value}`)
}
