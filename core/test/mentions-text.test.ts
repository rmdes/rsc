import { describe, test, expect } from 'vitest'
import { linkMentions, mentionedAddresses, shortenMentions } from '@rsc/render/src/mentions.ts'
import { renderMarkdown } from '@rsc/render/src/render.ts'

const ADDRESS: Record<string, string> = { paul: 'https://a.test/u/paul', mira: 'https://b.test/u/mira' }
const resolve = (handle: string) => ADDRESS[handle] ?? null
const anyone = (handle: string) => `https://a.test/u/${handle}`
const P = '[@paul](https://a.test/u/paul)'
const M = '[@mira](https://b.test/u/mira)'

describe('linkMentions', () => {
  test.each([
    ['@paul hi', `${P} hi`], ['hi (@paul)', `hi (${P})`], ['**@paul**', `**${P}**`], ['_@paul_', `_${P}_`],
    ['@Paul', '[@Paul](https://a.test/u/paul)'], ['@paul, @paul.', `${P}, ${P}.`], ["@paul's", `${P}'s`], ['👋@paul', `👋${P}`],
    ['> a\n> b @paul', `> a\n> b ${P}`], ['- a\n  b @paul', `- a\n  b ${P}`], ['AT&amp;T foo\\_bar @paul', `AT&amp;T foo\\_bar ${P}`],
    ['| @paul |\n|---|', `| ${P} |\n|---|`], ['`a`\r\n\r\n@paul `@paul`', `\`a\`\r\n\r\n${P} \`@paul\``],
    ['[^a] @paul\n\n[^a]: see @paul', `[^a] ${P}\n\n[^a]: see ${P}`],
    ...[
      'me@paul.example', '@paul@site', '@paul.com', '@paul_b', '\\@paul', '@nobody', '`@paul`', '```\n@paul\n```', '    @paul',
      '[@paul](https://x.test)', '[a @paul b](https://x.test)', '![@paul](https://x.test/i.png)', '[r]: https://x.test/@paul "@paul"\n\n[r]',
      '<b title="@paul">', 'https://x.test/@paul', 'x/@paul', '-@paul',
      '[^@paul]\n\n[^@paul]: note', '[^(@paul]\n\n[^(@paul]: note',
      'hi!@paul', // linked, it would be an image
      '**@paul**さん', '**hi @paul**你', '*@paul*a', '~~@paul~~1', // linked, the emphasis would no longer close
      '[docs]@paul\n\n[docs]: https://x.test', // linked, it would take the address of the link before it
      'नमस्ते@paul', 'e\u0301@paul', '@paul\u0301',
      '[ https://x.test/?to=@paul', // a link the parser finds late and gives no position
    ].map((t) => [t, t]),
  ])('%s', (from, to) => expect(linkMentions(from, resolve)).toBe(to))

  test('the first 10 different people, however often they are named', () => {
    const names = Array.from({ length: 11 }, (_, i) => `@p${i}`)
    const link = (name: string) => `[${name}](https://a.test/u/${name.slice(1)})`
    const linked = linkMentions([...names, ...names].join(' '), anyone)
    const once = [...names.slice(0, 10).map(link), '@p10']
    expect(linked).toBe([...once, ...once].join(' '))
    // Links already there count too: saving the stored text again changes nothing.
    expect(linkMentions(linked, anyone)).toBe(linked)
    expect(shortenMentions(linked, anyone)).toBe([...names, ...names].join(' '))
  })

  test('a text beyond the limits of the renderer, before or after linking, stays as typed', () => {
    const before = `@paul ${'*'.repeat(5_001)}`
    const marks = `@paul ${'* '.repeat(4_990)}`
    const long = `@paul ${'a'.repeat(99_990)}`
    const deep = `@paul\r\r${'>'.repeat(20)} a`
    for (const text of [before, marks, long, deep]) expect(linkMentions(text, resolve)).toBe(text)
    expect(renderMarkdown(linkMentions(`@paul ${'a'.repeat(5_000)}`, resolve))).toContain('<a href="https://a.test/u/paul"')
  })

  test.each([['@a ', 33_333], ['@', 100_000], ['@a ', 1_600], [`@${'a'.repeat(64)}_a `, 1_400], ['[@a](', 1_200], ['[@a](https://a.test/u/a)', 400]])(
    '%s many times is quick', (part, times) => {
      const text = part.repeat(times)
      const start = performance.now()
      linkMentions(text, anyone)
      shortenMentions(text, anyone)
      mentionedAddresses(text)
      expect(performance.now() - start).toBeLessThan(5_000) // it is well under one; quadratic growth would be minutes
    })
})

describe('shortenMentions', () => {
  test.each(['@paul hi', '> a\n> **@paul**, @mira and @nobody', '`@paul` @paul', '@Paul', 'a\r\n@paul'])('gives back %s', (text) =>
    expect(shortenMentions(linkMentions(text, resolve), resolve)).toBe(text))

  test.each([
    '[@paul](https://x.test/u/paul)', `\`${P}\``, `x${P}y`, '[@paul](https://a.test/u/paul "title")', '[@mira](https://a.test/u/paul)',
  ])('leaves %s alone', (text) => expect(shortenMentions(text, resolve)).toBe(text))

  test('shortens beside a name typed before that person joined', () => {
    const bob = (h: string) => (h === 'bob' ? 'https://a.test/u/bob' : resolve(h))
    expect(shortenMentions(`${P} @bob`, bob)).toBe('@paul @bob')
  })
})

test('mentionedAddresses: links that name a person and lead to that name, the first one wins', () => {
  const text = `${P} [@Mira](https://b.test/u/mira) [@paul](https://c.test/u/paul) [Zoe](https://a.test/u/zoe)
    [@ann](https://x.test) [@eve](https://a.test/u/mallory) [@joe](javascript:/u/joe) \`[@tom](https://a.test/u/tom)\` [@bad](https://)`
  expect([...mentionedAddresses(text)]).toEqual([['paul', 'https://a.test/u/paul'], ['mira', 'https://b.test/u/mira']])
  expect(mentionedAddresses(`${M} ${'*'.repeat(5_001)}`).size).toBe(0)
})
