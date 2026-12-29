import { test, expect } from 'vitest'
import { parseCandidates } from '../src/logical/acquisition.ts'
import { parseFeedWithMeta } from '../src/domain/ingest.ts'

// feedsmith 3 returns Atom text as { value, type }. acquisition.ts reads every field
// through str(), which turns an object into null: the item would lose its title and
// body without an error, and look edited to everyone.
const atom = (entry: string) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<title type="text">The Feed</title><id>urn:f</id><updated>2026-01-01T00:00:00Z</updated>
<entry><id>urn:1</id><link href="https://a.test/1"/><updated>2026-01-01T00:00:00Z</updated>${entry}</entry></feed>`

test.each([
  ['plain', '<title>One</title><content>body</content>', 'One', 'body'],
  ['html', '<title type="html">A &amp;amp; B</title><content type="html">&lt;p&gt;hi&lt;/p&gt;</content>', 'A &amp; B', '<p>hi</p>'],
  ['xhtml', '<title>One</title><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>hi <b>you</b></p></div></content>', 'One', '<p>hi <b>you</b></p>'], // the wrapper div belongs to Atom, not to the text
  ['xhtml entities stay escaped', '<title>One</title><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">1 &lt; 2</div></content>', 'One', '1 &lt; 2'],
  ['summary only', '<title>One</title><summary>short</summary>', 'One', 'short'],
  ['empty title', '<title></title><content>body</content>', null, 'body'],
])('Atom text survives: %s', async (_name, entry, title, content) => {
  const doc = atom(entry)
  const [c] = (await parseCandidates(doc)).candidates
  const material = JSON.parse(c.canonicalMaterial.toString())
  expect([material.title, material.content]).toEqual([title, content])
  expect(JSON.parse(c.rawEvidenceJson).sourceName).toBe('The Feed')
  const parsed = await parseFeedWithMeta(doc)
  expect([parsed.title, parsed.items[0].title, parsed.items[0].content]).toEqual(['The Feed', title, content])
})
