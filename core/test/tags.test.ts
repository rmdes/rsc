// Tags (docs/superpowers/plans/2027-01-01-tags.md).
import { expect, test } from 'vitest'
import { isTag, linkTags, splitTags, tagOf, tagsIn } from '@rsc/render/src/hashtags.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { discoverFeed } from '../src/domain/discovery.ts'
import { firstLink } from '../src/link-cards/pick.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { withTags } from '../src/logical/tags.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const html = (content: string) => renderPostHtml({ content, source: 'local' })

test('what is a hashtag, and what is not', () => {
  expect(tagsIn(html('#TidePools at the wall (#anemones), #tidepools #été #日本 #_x1'))).toEqual(['TidePools', 'anemones', 'été', '日本', '_x1'])
  for (const no of ['#1', '#2026', 'C#', 'a#b', 'https://a.example/#part', '`#code`', '```\n#code\n```', '# Heading', '&#39;x', `#${'a'.repeat(65)}`, 'http://x.example/a#b and ##double']) expect(tagsIn(html(no)), no).toEqual([])
  expect(tagsIn('<p>foo<b>#bar</b> <i>#baz</i></p><p>#new</p>')).toEqual(['baz', 'new'])
  // As Mastodon writes them: the whole link is a hashtag.
  expect(tagsIn('<p><a href="https://m.example/tags/foo" rel="noreferrer">#<span>Foo</span></a> <a href="https://x.example">see #bar here</a></p>')).toEqual(['Foo'])
  expect(['Web design', 'travel/north sea', 'AI-ethics', '2026', 'https://x.example/kind', '', 5, null].map(tagOf)).toEqual(['Webdesign', 'northsea', 'AIethics', null, null, null, null, null])
  expect(isTag('a b')).toBe(false)
  expect(isTag('half½')).toBe(false) // its address would be no tag
  expect(linkTags('#abc '.repeat(1000)).match(/<a /g)).toHaveLength(50)
})

test('a hashtag is a link where it stands, and nothing else changes', () => {
  expect(linkTags(html('See #TidePools, *#now* & `#code` [#in a link](https://a.example/#x)'))).toBe('<p>See <a href="/tag/tidepools" rel="tag">#TidePools</a>, <em><a href="/tag/now" rel="tag">#now</a></em> &amp; <code>#code</code> <a href="https://a.example/#x" rel="noreferrer">#in a link</a></p>')
  expect(linkTags('<p>#été</p>')).toBe('<p><a href="/tag/%C3%A9t%C3%A9" rel="tag">#été</a></p>')
  for (const same of ['<p>It&#39;s 5 &lt; 6 #1</p>', '<p>a < b #</p>', '']) expect(linkTags(same)).toBe(same)
  const start = performance.now()
  for (const evil of ['#'.repeat(200_000), '#a '.repeat(60_000), `<p>${'<b>#'.repeat(40_000)}`, `#${'a'.repeat(200_000)}`]) { linkTags(evil); tagsIn(evil); splitTags(evil) }
  expect(performance.now() - start).toBeLessThan(2000)
})

test('tags at the end of a text: put there, not twice, and taken apart again', () => {
  expect(withTags('Low tide', ['tidepools', 'web design', 'TidePools', '2026'])).toBe('Low tide\n\n#tidepools #webdesign')
  expect(withTags('Low #tidepools', ['tidepools'])).toBe('Low #tidepools')
  expect(withTags('Low tide\n\n#one', ['two'])).toBe('Low tide\n\n#one #two')
  expect(withTags('', ['two'])).toBe('#two')
  expect(splitTags('Low tide\n\n#one #two\n')).toEqual({ body: 'Low tide', tags: ['one', 'two'] })
  expect(splitTags('#one')).toEqual({ body: '', tags: ['one'] })
  for (const whole of ['Low #tide', 'a\n\n#one and two', '']) expect(splitTags(whole)).toEqual({ body: whole, tags: [] })
})

test('a link that is only a hashtag gets no card', () => {
  expect(firstLink('<p><a href="https://m.example/tags/foo">#foo</a> <a href="https://b.example/1">post</a></p>', [])).toBe('https://b.example/1')
  expect(firstLink('<p><a href="https://git.example/42">#42</a></p>', [])).toBe('https://git.example/42')
})

async function setup() {
  const t = await makeTestApp(), now = () => new Date().toISOString(), lookupFn = async () => [{ address: '93.184.216.34' }]
  const read = async (url: string, body: string) => {
    const fetchFn = (async () => new Response(body)) as unknown as typeof fetch
    t.repo.raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
    await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(url, { kind: 'scheduled' }, undefined)
    const { runVerificationBatch } = createVerificationRunner({ db: t.db, store: t.store, lookupFn, fetchFn })
    await drainReconciliationAsync({ store: t.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.raw.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, user.id)
    if (approved) t.repo.people.stampApproved(user.id, now())
    const go = async (method: string, path: string, body?: unknown) => { const res = await t.send(method, path, cookie, body); return { status: res.status, body: await res.json() as any } }
    return {
      ...user, go, post: async (content: string, more: object = {}) => (await go('POST', '/posts', { content, ...more })).body.post?.id as string,
      follow: (tag: string, more: object = {}) => go('POST', '/me/tags', { tag, on: true, ...more }),
      following: async () => (await go('GET', `/timeline?followed_by=${user.handle}`)).body.timeline as any[],
    }
  }
  const tagged = async (query: string) => { const res = await t.app.request(`/timeline?${query}`); return res.ok ? ((await res.json()) as any).timeline.map((i: any) => i.id) as string[] : res.status }
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))!
  return { ...t, read, member, tagged, item, xml: async (path: string) => { const r = await t.app.request(path); return r.ok ? await r.text() : r.status } }
}
const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Tidelog</title>${items}</channel></rss>`
const entry = (n: number, more = '', text = `Post ${n}`) => `<item><guid>https://t.example/${n}</guid><link>https://t.example/${n}</link><description><![CDATA[${text}]]></description>${more}</item>`

test('the page of a tag: posts of members and feeds, also replies, whatever the spelling; changed and deleted with the post', async () => {
  const s = await setup(), ann = await s.member('ann')
  const one = await ann.post('Three kinds! #TidePools #anemones'), none = await ann.post('Nothing here')
  const reply = await ann.post('Me too #tidepools', { inReplyTo: none })
  await s.read('https://t.example/feed', rss(entry(1, '<category>Tide pools</category><category>2026</category>') + entry(2, '', '<p>About #tidepools</p>')))
  expect(s.item(one).tags).toEqual([{ name: 'TidePools', inText: true }, { name: 'anemones', inText: true }])
  const ids = await s.tagged('tag=TIDEPOOLS') as string[]
  expect(ids).toHaveLength(4)
  expect(ids).toEqual(expect.arrayContaining([one, reply]))
  expect(ids.map((id) => s.item(id).tags.find((t) => !t.inText)?.name).filter(Boolean)).toEqual(['Tidepools'])
  expect(await s.tagged(`tag=tidepools&author=${ann.handle}`)).toEqual([reply, one])
  const publisher = (s.item(ids.find((id) => id !== one && id !== reply)!).selectedAuthor as { id: string }).id
  expect(await s.tagged(`tag=tidepools&publisher=${publisher}`)).toHaveLength(2)
  for (const bad of ['tag=', 'tag=a%20b', 'tag=12', `tag=x&author=${ann.handle}&publisher=${publisher}`, 'tag=x&origin=local', 'tag=x&author=']) expect(await s.tagged(bad), bad).toBe(400)
  expect(await s.tagged('tag=x&author=nobody')).toBe(404)
  // However it stands in the source: what is a link is also found.
  const shown = ['**#bold**', '*#now* x', '\\#escaped', '&nbsp;#space', '| a |\n|---|\n| #cell |']
  for (const text of shown) expect(s.item(await ann.post(text)).tags, text).toHaveLength(1)
  await s.read('https://m.example/feed', rss(entry(7, '<category>foo</category>', '<p>Hi <a href="https://m.example/tags/foo" class="hashtag">#<span>foo</span></a> &#8220;x</p>')))
  expect(s.item((await s.tagged('tag=foo') as string[])[0]).tags).toEqual([{ name: 'foo', inText: true }])
  await ann.go('PATCH', `/posts/${one}`, { content: 'Three kinds! #anemones' })
  await ann.go('DELETE', `/posts/${reply}`)
  expect(await s.tagged(`tag=tidepools&author=${ann.handle}`)).toEqual([])
  expect(s.repo.raw.prepare('SELECT count(*) FROM item_tags WHERE logical_item_id = ?').pluck().get(reply)).toBe(0)
  // Hidden by the admin, as everywhere.
  s.repo.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = '2027-01-01' WHERE origin = 'remote'`).run()
  expect(await s.tagged('tag=tidepools')).toEqual([])
})

test('tags that a feed sends later are taken over, and the post is not edited', async () => {
  const s = await setup()
  await s.read('https://t.example/feed', rss(entry(1)))
  const [id] = await s.tagged('') as string[]
  expect(s.item(id)).toMatchObject({ tags: [], updatedAt: null })
  await s.read('https://t.example/feed', rss(entry(1, '<category>One</category>')))
  expect(s.item(id)).toMatchObject({ tags: [{ name: 'One', inText: false }], updatedAt: null })
  await s.read('https://t.example/feed', rss(entry(1, '<category>Two</category>')))
  expect(s.item(id)).toMatchObject({ tags: [{ name: 'Two' }], updatedAt: null })
  await s.read('https://t.example/feed', rss(entry(1)))
  expect(s.item(id)).toMatchObject({ tags: [], updatedAt: null }) // taken back
  // Only the tags: other markdown under the same HTML is no quiet way to change what people read.
  const md = (text: string, tag: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>x</title><item><guid>https://t.example/8</guid><description>Same</description><source:markdown>${text}</source:markdown><category>${tag}</category></item></channel></rss>`
  await s.read('https://md.example/feed', md('Good', 'a1'))
  const [marked] = await s.tagged('tag=a1') as string[]
  await s.read('https://md.example/feed', md('Evil', 'a2'))
  expect(s.item(marked)).toMatchObject({ contentMarkdown: 'Good', tags: [{ name: 'a2' }], updatedAt: null })
  await s.read('https://t.example/feed', rss(entry(1, '<category>Two</category>', 'Now #three')))
  expect(s.item(id)).toMatchObject({ tags: [{ name: 'three', inText: true }, { name: 'Two', inText: false }], updatedAt: expect.any(String) })
  await s.read('https://a.example/feed', `<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><id>a1</id><title>x</title><content>y</content><link href="https://a.example/1"/><category term="t1" label="T One"/><category term="t2"/></entry></feed>`)
  await s.read('https://j.example/feed', JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'J', items: [{ id: '1', url: 'https://j.example/1', content_text: 'z', tags: ['t1', 'TOne'] }] }))
  expect(await s.tagged('tag=tone')).toHaveLength(2)
  expect(await s.tagged('tag=t2')).toHaveLength(1)
  expect(discoverFeed('<div class="h-feed"><div class="h-entry"><a class="u-url" href="/1">x</a><p class="e-content">Hi</p><span class="p-category">Tide</span></div></div>', 'https://h.example/').hentries[0].categories).toEqual(['Tide'])
  // Any number of them from a stranger.
  await s.read('https://t.example/feed', rss(entry(9, Array.from({ length: 900 }, (_, i) => `<category>c${i}x</category>`).join(''))))
  expect(s.repo.raw.prepare('SELECT max(n) FROM (SELECT count(*) AS n FROM item_tags GROUP BY logical_item_id)').pluck().get()).toBe(50)
})

test('feeds: ours say the tags, and a tag has one of its own, without guests', async () => {
  const s = await setup(), ann = await s.member('ann')
  const id = await ann.post('Three! #TidePools')
  await s.read('https://t.example/feed', rss(entry(1, '<category>tidepools</category>')))
  const own = await s.xml(`/users/${ann.handle}/feed.xml`) as string
  expect(own).toContain('<category>TidePools</category>')
  expect(own).not.toContain('/tag/') // a link in the text would make every old post look edited elsewhere
  expect(JSON.parse(await s.xml(`/users/${ann.handle}/feed.json`) as string).items[0].tags).toEqual(['TidePools'])
  const feed = await s.xml('/tag/TidePools/feed.xml') as string
  expect(feed).toContain('<title>#tidepools on rsc.test</title>')
  expect(feed).toContain(`${PUB}/post/${id}`)
  expect(feed).toContain('https://t.example/1')
  const hers = await s.xml(`/tag/tidepools/feed.xml?author=${ann.handle}`) as string
  expect(hers).toContain('<title>#tidepools from ann</title>')
  expect(hers).not.toContain('https://t.example/1')
  s.repo.raw.prepare('UPDATE posts SET local_only = 1').run()
  expect(await s.xml(`/tag/tidepools/feed.xml?author=${ann.handle}`)).toBe(404)
  for (const no of ['/tag/nothing/feed.xml', '/tag/12/feed.xml', '/tag/tidepools/feed.xml?author=nobody']) expect(await s.xml(no), no).toBe(404)
})

test('following a tag: of everybody, of a member, of a feed; seen only by who follows it', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), eve = await s.member('eve', false)
  const one = await ann.post('Three! #TidePools'), other = await ann.post('Soup #cooking'), reply = await ann.post('Yes #tidepools', { inReplyTo: other })
  await s.read('https://t.example/feed', rss(entry(1, '<category>tidepools</category><category>cooking</category>')))
  const remote = (await s.tagged('tag=tidepools') as string[]).find((id) => s.item(id).origin === 'remote')!
  const ids = async () => (await bob.following()).map((i) => i.id).sort()
  expect(await ids()).toEqual([])
  expect((await bob.follow('TidePools')).status).toBe(200)
  await bob.follow('tidepools') // twice is once
  expect(await ids()).toEqual([one, remote].sort()) // not the reply, as in all of Following
  expect(await ids()).not.toContain(reply)
  expect((await bob.following()).map((i) => [i.byTag, i.classification.personal])).toEqual(expect.arrayContaining([['TidePools', true], ['tidepools', true]]))
  // Nobody else learns of it.
  expect((await (await s.app.request(`/timeline?followed_by=${bob.handle}`)).json() as any).timeline).toEqual([])
  expect((await ann.go('GET', `/timeline?followed_by=${bob.handle}`)).body.timeline).toEqual([])
  expect(s.item(one)).not.toHaveProperty('byTag')
  // Only of ann, only of the feed.
  await bob.follow('tidepools', { on: false })
  expect(await ids()).toEqual([])
  await bob.follow('cooking', { author: ann.handle })
  expect(await ids()).toEqual([other])
  const publisher = (s.item(remote).selectedAuthor as { id: string }).id
  await bob.follow('cooking', { publisher })
  expect(await ids()).toEqual([other, remote].sort())
  expect((await bob.go('GET', '/me/tags')).body.tags).toEqual([
    { tag: 'cooking', author: { id: ann.id, handle: ann.handle, displayName: 'ann' }, publisher: null }, { tag: 'cooking', author: null, publisher: { id: publisher, displayName: 'Tidelog' } },
  ])
  // Named is the tag that is followed of this author, not another one of the post.
  await bob.follow('tide', { publisher })
  const both = await ann.post('Soup #tide #cooking')
  expect((await bob.following()).find((i) => i.id === both).byTag).toBe('cooking')
  await bob.follow('tide', { publisher, on: false })
  // Whoever follows ann anyway is not told of the tag.
  await bob.go('POST', '/me/follows', { handle: ann.handle })
  expect((await bob.following()).find((i) => i.id === other)).not.toHaveProperty('byTag')
  expect((await bob.following()).filter((i) => i.id === other)).toHaveLength(1)
  expect((await eve.follow('x')).status).toBe(403)
  expect((await s.app.request('/me/tags')).status).toBe(401)
  expect([(await bob.follow('a b')).status, (await bob.follow('x', { author: 'nobody' })).status, (await bob.follow('x', { publisher: 'nothing' })).status, (await bob.follow('x', { author: ann.handle, publisher })).status]).toEqual([400, 404, 404, 400])
  // The account goes, and with it what was followed of it.
  s.store.deleteLocalAccount({ accountId: ann.id, actorId: ann.id, now: new Date().toISOString() })
  expect((await bob.go('GET', '/me/tags')).body.tags).toHaveLength(1)
})

test('version 52 finds the tags in the texts there are; going back and forward again keeps them', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'a.db'), first = await createSqliteRepository(file)
  const back = (raw: typeof first.raw) => { raw.exec('DROP TABLE item_tags; DROP TABLE tag_follows'); raw.pragma('user_version = 51') }
  first.raw.exec(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('u', 'local', 'u', 'u', '2026-01-01');
    INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at) VALUES ('p', 'u', 'local', 'g', 'Old #Tide and \`#code\`', '2026-01-01', '2026-01-01');
    INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, created_at) VALUES ('p', 'local', '2026-01-01', 'none', '2026-01-01');
    UPDATE logical_activation_v2 SET converted_at = '2026-08-01'`)
  back(first.raw)
  first.raw.close()
  const second = await createSqliteRepository(file)
  expect(second.raw.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length)
  expect(second.raw.prepare('SELECT tag, name, in_text FROM item_tags').all()).toEqual([{ tag: 'tide', name: 'Tide', in_text: 1 }])
  second.raw.close()
})
