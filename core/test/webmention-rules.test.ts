import { test, expect, vi } from 'vitest'
import { decide, authorKey, countingHost, siteOf, webUrl, type Mode, type Rule } from '../src/webmentions/rules.ts'

const ANN = authorKey('https://a.example/ann')
const sender = { site: 'a.example', authorUrl: ANN }
const nobody = { site: 'a.example', authorUrl: '' }
const rule = (over: Partial<Rule>): Rule => ({ byAdmin: false, action: 'allow', covers: 'person', site: 'a.example', authorUrl: ANN, ...over })
// A person block has no site; a site rule has no author.
const allowPerson = rule({}), blockPerson = rule({ action: 'block', site: '' })
const allowSite = rule({ covers: 'site', authorUrl: '' }), blockSite = rule({ covers: 'site', authorUrl: '', action: 'block' })

test.each<[string, Rule[], [string, string, string]]>([
  ['no rule', [], ['waiting', 'waiting', 'waiting']],
  ['allow a person', [allowPerson], ['shown', 'waiting', 'waiting']],
  ['allow a site', [allowSite], ['shown', 'waiting', 'waiting']],
  ['block a person', [blockPerson], ['drop', 'drop', 'drop']],
  ['block a site', [blockSite], ['drop', 'drop', 'drop']],
])('%s, under accept, hold and off', (_, rules, expected) => {
  for (const byAdmin of [false, true]) {
    const got = (['accept', 'hold', 'off'] as Mode[]).map((m) => decide(sender, m, rules.map((r) => ({ ...r, byAdmin }))))
    expect(got).toEqual(expected)
  }
})

test('a block beats an allow, whoever made either', () => {
  for (const byAdmin of [false, true]) {
    expect(decide(sender, 'accept', [{ ...allowPerson, byAdmin }, { ...blockSite, byAdmin: !byAdmin }])).toBe('drop')
    expect(decide(sender, 'accept', [{ ...allowSite, byAdmin }, { ...blockPerson, byAdmin: !byAdmin }])).toBe('drop')
  }
})

test('approving a page without an author covers the other authorless pages of that site only', () => {
  const rules = [rule({ authorUrl: '' })]
  expect(decide(nobody, 'accept', rules)).toBe('shown')
  expect(decide(sender, 'accept', rules)).toBe('waiting')
  expect(decide({ ...nobody, site: 'b.example' }, 'accept', rules)).toBe('waiting')
})

test('an allowed author on another site waits; a blocked one is dropped on any', () => {
  const elsewhere = { ...sender, site: 'bridge.example' }
  expect(decide(elsewhere, 'accept', [allowPerson])).toBe('waiting')
  expect(decide(elsewhere, 'accept', [blockPerson])).toBe('drop')
  expect(decide(nobody, 'accept', [rule({ action: 'block', site: '', authorUrl: '' })])).toBe('waiting')
})

test('a site block covers the hosts under it, a site allow does not', () => {
  const at = (site: string) => ({ ...nobody, site })
  expect(decide(at('x.a.example'), 'accept', [blockSite])).toBe('drop')
  expect(decide(at('ba.example'), 'accept', [blockSite])).toBe('waiting')
  expect(decide(at('x.a.example'), 'accept', [allowSite])).toBe('waiting')
})

test('a host is read in lower case and without its trailing dot', () => {
  expect(siteOf('https://A.example./')).toBe('a.example')
  expect(siteOf('https://a.example..:8443/p')).toBe('a.example')
  expect(decide({ site: siteOf('https://A.example./x'), authorUrl: '' }, 'accept', [blockSite])).toBe('drop')
})

test('www. is the same site, unless nothing with a dot remains', () => {
  expect(siteOf('https://WWW.jane.example./x')).toBe('jane.example')
  expect(siteOf('https://www.www.jane.example/')).toBe('www.jane.example') // one, as pageKey does
  expect(siteOf('https://wwwjane.example/')).toBe('wwwjane.example')
  expect(siteOf('https://www.example/')).toBe('www.example')
  expect(siteOf('https://www/')).toBe('www')
})

test('an author under its usual spellings is one key', () => {
  expect(authorKey(null)).toBe('')
  expect(authorKey('')).toBe('')
  expect(authorKey('not an address')).toBe('')
  for (const url of ['http://a.example/ann', 'https://www.a.example/ann/', 'https://A.Example./ann']) expect(authorKey(url)).toBe(ANN)
  expect(authorKey('https://a.example/bob')).not.toBe(ANN)
})

test('for counting a host is its last two labels, an IP address the whole of it', () => {
  expect(countingHost('a.b.c.example')).toBe('c.example')
  expect(countingHost('c.example')).toBe('c.example')
  expect(countingHost('192.0.2.7')).toBe('192.0.2.7')
  expect(countingHost('[2001:db8::1]')).toBe('[2001:db8::1]')
  expect(countingHost('[::ffff:c000:207]')).toBe('[::ffff:c000:207]')
})

test('an address over 2,048 characters is refused without parsing it', () => {
  const parse = vi.spyOn(URL, 'canParse')
  try {
    for (const v of [`https://${'é'.repeat(100_000)}.test/`, `https://x.test/${'a'.repeat(2048)}`]) expect(webUrl(v)).toBeNull()
    expect(parse).not.toHaveBeenCalled()
  } finally {
    parse.mockRestore()
  }
  expect(webUrl(`https://x.test/${'a'.repeat(2033)}`)?.href).toHaveLength(2048)
  expect(webUrl(`https://x.test/${'é'.repeat(1000)}`)).toBeNull() // too long once written out
})
