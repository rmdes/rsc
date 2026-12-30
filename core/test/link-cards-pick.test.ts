import { expect, test } from 'vitest'
import { askOembed } from '../src/domain/page-lookup.ts'
import { pickPage, worthShowing } from '../src/link-cards/pick.ts'
import { dto } from './dto-helper.ts'

const US = 'https://rsc.test'
const news = (over = {}) => dto({ origin: 'remote', title: 'Bridge reopens', permalink: 'https://news.test/bridge', content: '<a href="https://news.test/bridge">Article</a> · <a href="https://talk.test/1">Comments</a>', ...over })
const note = (content: string, over = {}) => dto({ origin: 'remote', title: null, permalink: 'https://jane.test/1', content, ...over })
const enclosure = (url: string, mimeType: string) => ({ url, mimeType, title: null, sizeBytes: null, durationSeconds: null })

test('a titled post points to its own page', () => {
  expect(pickPage(news(), US)).toEqual({ kind: 'own', asked: 'https://news.test/bridge' })
  expect(pickPage(news({ permalink: 'https://news.test/bridge#top' }), null)).toEqual({ kind: 'own', asked: 'https://news.test/bridge' })
})

test.each([
  ['500 characters', { content: `<p>${'x'.repeat(500)}</p>` }],
  ['a picture', { content: '<img src="https://news.test/a.jpg">' }],
  ['a picture among its enclosures', { enclosures: [enclosure('https://news.test/a.jpg', 'image/jpeg')] }],
  ['a video among its enclosures', { enclosures: [enclosure('https://news.test/a.mp4', 'video/mp4')] }],
  ['no address', { permalink: null }],
  ['an address here', { permalink: 'https://www.rsc.test/post/1' }],
])('a titled post with %s gets none', (_n, over) => { expect(pickPage(news(over), US)).toBeNull() })

test.each([
  '<img src="/p" width="1" height="1">',
  '<img height=\'16\' src=x>',
  '<img alt="" width=20 src="https://s.w.org/images/core/emoji/x.png">',
  '<img src="https://s.w.org/x.png" class="wp-smiley" style="height: 1em; max-height: 1em;" />',
  '<img src="/p" style="width:1px;height:1px">',
])('a counting pixel or emoji is no picture: %s', (img) => {
  expect(pickPage(news({ content: `Text ${img}` }), US)?.kind).toBe('own')
})

test.each([
  '<img src="https://news.test/p.jpg?width=20">',
  '<img src="https://news.test/p.jpg?a=1&amp;width=20" alt="">',
  '<img data-width="1" width="640" src=x>',
  '<img src="https://news.test/p.jpg" width="100%" style="max-width: 20px">',
])('a picture is one: %s', (img) => {
  expect(pickPage(news({ content: `Text ${img}` }), US)).toBeNull()
})

test('a post without a title points to its first link elsewhere', () => {
  const c = '<a href="https://social.test/@ann" class="u-url mention">@<span>ann</span></a> <a href="https://social.test/tags/x">#x</a> <a href="https://jane.test/2">mine</a> <a href="https://rsc.test/post/9">here</a> <a href="https://x.test/cat.JPG?w=1">cat</a> <a href="https://x.test/a.pdf">pdf</a> <a href="https://garden.test/ferns#a">ferns</a> <a href="https://later.test/">x</a>'
  expect(pickPage(note(c), US)).toEqual({ kind: 'link', asked: 'https://garden.test/ferns' })
})

test('a post written here: markdown, mentions left out', () => {
  const local = (content: string, over = {}) => dto({ origin: 'local', title: null, content, permalink: 'https://rsc.test/post/1', ...over })
  const said = '[@ann](https://o.test/u/ann) see https://garden.test/ferns'
  expect(pickPage(local(said), US)).toEqual({ kind: 'link', asked: 'https://garden.test/ferns' })
  // One with a title gets none: its own page is here.
  expect(pickPage(local(said, { title: 'Ferns' }), US)).toBeNull()
})

test('a reply to a web page gets none, it has its card; a reply to a post may', () => {
  const reply = (over = {}) => dto({ origin: 'local', content: 'see https://garden.test/ferns', replyAddress: 'https://web.test/page', ...over })
  expect(pickPage(reply(), US)).toBeNull()
  expect(pickPage(reply({ parentLogicalItemId: 'p0' }), US)?.asked).toBe('https://garden.test/ferns')
})

test('no link, only text', () => { expect(pickPage(note('<p>Hi</p>'), US)).toBeNull() })

// What feeds really carry.
test('hnrss: the linked article, not the discussion', () => {
  const content = '\n<p>Article URL: <a href="https://blog.test/sqlite">https://blog.test/sqlite</a></p>\n<p>Comments URL: <a href="https://news.ycombinator.com/item?id=1">https://news.ycombinator.com/item?id=1</a></p>\n<p>Points: 12</p>\n<p># Comments: 3</p>\n'
  expect(pickPage(news({ permalink: 'https://blog.test/sqlite', content }), US)).toEqual({ kind: 'own', asked: 'https://blog.test/sqlite' })
})

test('a WordPress excerpt: a summary that goes on is kept, the excerpt again is not', () => {
  const item = news({ content: '<p>The crossing was closed since [&#8230;]</p>\n<p>The post <a href="https://news.test/bridge">Bridge reopens</a> appeared first on <a href="https://news.test">News</a>.</p>\n' })
  expect(pickPage(item, US)?.kind).toBe('own')
  const page = { title: 'T', picture: false, site: 'news.test' }
  expect(worthShowing('own', item, { ...page, summary: 'The crossing was closed since a freighter struck it […]' })).toEqual({ title: null, summary: 'The crossing was closed since a freighter struck it […]' })
  expect(worthShowing('own', item, { ...page, summary: 'The crossing was closed since […]' })).toBeNull()
})

test('a Mastodon item: past the mention and the hashtag to the link', () => {
  const content = '<p><span class="h-card" translate="no"><a href="https://other.test/@bob" class="u-url mention">@<span>bob</span></a></span> look <a href="https://garden.test/ferns" target="_blank" rel="nofollow noopener noreferrer" translate="no"><span class="invisible">https://</span><span class="">garden.test/ferns</span><span class="invisible"></span></a> <a href="https://social.test/tags/ferns" class="mention hashtag" rel="tag">#<span>ferns</span></a></p>'
  expect(pickPage(note(content, { permalink: 'https://social.test/@ann/1' }), US)).toEqual({ kind: 'link', asked: 'https://garden.test/ferns' })
})

test('micro.blog: a picture in the note does not count, the link does', () => {
  const content = '<p><a href="https://micro.blog/bob">@bob</a> Reading <a href="https://book.test/dune">Dune</a>.</p>\n<img src="https://jane.test/uploads/2026/a.jpg" width="600" height="450" alt="">'
  expect(pickPage(note(content, { permalink: 'https://jane.test/2026/1.html' }), US)).toEqual({ kind: 'link', asked: 'https://book.test/dune' })
})

test('a short link post with a title points to its own page, not to what it links', () => {
  const content = '<p><a href="https://video.test/1">A lovely short film</a> about ferns.</p>'
  expect(pickPage(news({ permalink: 'https://kottke.test/26/12/ferns', content }), US)).toEqual({ kind: 'own', asked: 'https://kottke.test/26/12/ferns' })
})

test('a podcast episode keeps its page', () => {
  const item = news({ content: '<p>This week: bridges.</p>', enclosures: [enclosure('https://cdn.test/e1.mp3', 'audio/mpeg')] })
  expect(pickPage(item, US)).toEqual({ kind: 'own', asked: 'https://news.test/bridge' })
})

test('a post of another RSC site: names are no links, the sender\'s own site neither', () => {
  const content = '<p><a href="https://rsc.test/u/ann" rel="noreferrer">@ann</a> <a href="https://peer.test/post/8" rel="noreferrer">as I said</a>, <a href="https://garden.test/ferns" rel="noreferrer">ferns</a></p>'
  expect(pickPage(note(content, { permalink: 'https://peer.test/post/9' }), US)).toEqual({ kind: 'link', asked: 'https://garden.test/ferns' })
})

const page = (over = {}) => ({ title: 'T', summary: 'S', picture: true, site: 'news.test', ...over })

test('own: a picture, or a summary that says more; never the title', () => {
  const item = news({ content: 'The crossing was closed since […]' })
  expect(worthShowing('own', item, page({ summary: 'Trams run again from Monday, cars in spring.' }))).toEqual({ title: null, summary: 'Trams run again from Monday, cars in spring.' })
  expect(worthShowing('own', item, page({ summary: 'The crossing was closed since a freighter struck it.' }))).toEqual({ title: null, summary: 'The crossing was closed since a freighter struck it.' })
  expect(worthShowing('own', item, page({ summary: 'The crossing was…' }))).toEqual({ title: null, summary: null })
  expect(worthShowing('own', item, page({ summary: null, picture: false }))).toBeNull()
  const curled = news({ content: '<p>It&rsquo;s been &ldquo;closed&rdquo; since [&hellip;]</p>' })
  expect(worthShowing('own', curled, page({ summary: 'It\'s been "closed"…' }))).toEqual({ title: null, summary: null })
  const blocks = news({ content: '<div>Closed since May.</div><div>Open again &amp; busy.</div>' })
  expect(worthShowing('own', blocks, page({ summary: 'Closed since May. Open again & busy.' }))).toEqual({ title: null, summary: null })
})

test('link: a title or a summary', () => {
  expect(worthShowing('link', note('x'), page({ title: 'On ferns', summary: 'They like shade.', picture: false }))).toEqual({ title: 'On ferns', summary: 'They like shade.' })
  expect(worthShowing('link', note('x'), page({ title: null, summary: null }))).toBeNull()
})

// This runs in the main thread over whatever a feed says.
test.each([
  '<img '.repeat(200_000), '<a href="'.repeat(100_000), '<b>'.repeat(300_000), '<div>'.repeat(100_000), '<p><b class=x>'.repeat(50_000),
  '<a href="https://a.test/"><table>'.repeat(20_000), '<a href="https://a.test/"><div>'.repeat(20_000), '<a href="https://a.test/1">#</a>'.repeat(20_000),
  `<img width=${' '.repeat(100_000)}>`, `<img ${'width= '.repeat(20_000)}>`, `a${' '.repeat(100_000)}b`, '&'.repeat(100_000),
])('huge and hostile text costs little: %#', (content) => {
  const t = performance.now()
  pickPage(news({ content }), US)
  pickPage(note(content), US)
  worthShowing('own', news({ content }), page({ summary: `S${' '.repeat(2000)}x` }))
  expect(performance.now() - t).toBeLessThan(500)
})

test('oEmbed: author, title and thumbnail as plain text; its html is not read', async () => {
  const said = { author_name: 'Ann', author_url: 'https://video.test/ann', title: 'Ferns', thumbnail_url: 'https://video.test/t.jpg', html: '<script>' }
  expect(await askOembed(async (url) => ({ kind: 'page', url, html: JSON.stringify(said) }), 'https://video.test/oembed'))
    .toEqual({ author: { name: 'Ann', url: 'https://video.test/ann' }, title: 'Ferns', picture: 'https://video.test/t.jpg' })
  expect(await askOembed(async () => ({ kind: 'gone' }), 'https://video.test/oembed')).toEqual({ author: null, title: null, picture: null })
})

// What a visitor sees, not only what `content` holds.
test('a link with nothing in it is not picked, a linked picture is', () => {
  const bridgy = '<a class="u-bridgy-fed" href="https://fed.brid.gy/" hidden="from-humans"></a>'
  expect(pickPage(note(`<p>Just a thought.</p> ${bridgy}`), US)).toBeNull()
  expect(pickPage(note(`${bridgy} <a href="https://garden.test/ferns">ferns</a>`), US)?.asked).toBe('https://garden.test/ferns')
  expect(pickPage(note('<a href="https://garden.test/ferns"> \u200b </a> <a href="https://later.test/">x</a> <a href="https://garden.test/ferns">ferns</a>'), US)?.asked).toBe('https://later.test/')
  expect(pickPage(note('<a href="https://garden.test/ferns"><img src="https://jane.test/a.jpg"></a>'), US)?.asked).toBe('https://garden.test/ferns')
  expect(pickPage(dto({ origin: 'local', content: '[](https://fed.brid.gy/) Hi' }), US)).toBeNull()
})

test.each([
  ['500 characters of markdown', { content: '', contentMarkdown: 'x'.repeat(500) }],
  ['a longer text in markdown than the excerpt', { content: 'x…', contentMarkdown: 'word '.repeat(120) }],
  ['a markdown picture', { content: '', contentMarkdown: 'Look ![a fern](https://news.test/a.jpg)' }],
  ['a markdown picture with brackets in its words', { content: '', contentMarkdown: 'Look ![a fern [1]](https://news.test/a.jpg)' }],
  ['an <img> in its markdown', { content: '', contentMarkdown: 'Look <img src="https://news.test/a.jpg">' }],
])('a titled post with %s gets none', (_n, over) => { expect(pickPage(news(over), US)).toBeNull() })

test('a summary the markdown already says is dropped', () => {
  const item = news({ content: '', contentMarkdown: 'The **crossing** was [closed](https://news.test/closed) since May, and more.' })
  expect(pickPage(item, US)?.kind).toBe('own')
  expect(worthShowing('own', item, page({ picture: false, summary: 'The crossing was closed since May…' }))).toBeNull()
})

test.each(['https://news.test/closed "Since May"', "<https://news.test/closed> 't'", 'https://news.test/closed_(road) (t)'])('a link target with more than an address is left out when texts are compared: %s', (target) => {
  const item = news({ content: '', contentMarkdown: `The crossing was [closed](${target}) since May, and more.` })
  expect(worthShowing('own', item, page({ picture: false, summary: 'The crossing was closed since May…' }))).toBeNull()
})

test.each([
  ['a bare address', 'Ferns: https://garden.test/ferns.', 'https://garden.test/ferns'],
  ['a bracketed one', 'Read [about ferns](https://garden.test/ferns "title") today', 'https://garden.test/ferns'],
  ['one in angle brackets', '<https://garden.test/ferns>', 'https://garden.test/ferns'],
  ['one with brackets of its own', '(see https://wiki.test/Fern_(plant))', 'https://wiki.test/Fern_(plant)'],
  ['past names, tags, pictures, files and own site', '[@ann](https://o.test/u/ann) [#x](https://o.test/tags/x) ![a](https://img.test/a) https://jane.test/2 https://rsc.test/post/1 https://x.test/a.pdf https://m.test/@bob [ferns](https://garden.test/ferns)', 'https://garden.test/ferns'],
  ['a linked picture', '[![a](https://img.test/a.jpg)](https://garden.test/ferns)', 'https://garden.test/ferns'],
  ['past a picture with a title', '![a](https://img.test/a "A \'fern\'") ![b](https://img.test/b \'t\') ![c](https://img.test/c (t)) https://garden.test/ferns', 'https://garden.test/ferns'],
  ['past a picture with brackets in its address or words', '![a](https://img.test/a_(1)) ![b [1]](https://img.test/b) ![c](<https://img.test/c d>) https://garden.test/ferns', 'https://garden.test/ferns'],
  ['a linked picture with a title', '[![a](https://img.test/a "t")](https://garden.test/ferns "t")', 'https://garden.test/ferns'],
  ['escaped characters', '[ferns](https://garden.test/the\\_ferns\\_\\(plant\\)?a=1&amp;b=2)', 'https://garden.test/the_ferns_(plant)?a=1&b=2'],
  ['escaped characters in a bare address', 'See https://garden.test/the\\_ferns?a=1&amp;b=2.', 'https://garden.test/the_ferns?a=1&b=2'],
  ['past a label nobody can see', '[\u200b \u2060](https://fed.brid.gy/) [ferns](https://garden.test/ferns)', 'https://garden.test/ferns'],
])('a post that has only markdown: %s', (_n, contentMarkdown, asked) => {
  expect(pickPage(note('', { contentMarkdown }), US)).toEqual({ kind: 'link', asked })
})

test('markdown without a link gives none, and HTML in `content` is what is read when there', () => {
  expect(pickPage(note('', { contentMarkdown: 'Hi [](https://fed.brid.gy/) ![a](https://img.test/a)' }), US)).toBeNull()
  expect(pickPage(note('<p>Hi</p>', { contentMarkdown: 'https://garden.test/ferns' }), US)).toBeNull()
})

test.each([
  [null, 'https://news.test/a.JPG?w=1'],
  ['application/octet-stream', 'https://news.test/a.mp4'],
])('an enclosure typed %s counts by its extension', (mime, url) => {
  expect(pickPage(news({ enclosures: [{ ...enclosure(url, 'x'), mimeType: mime }] }), US)).toBeNull()
})

test('an enclosure that is no picture by type or extension does not count', () => {
  expect(pickPage(news({ enclosures: [{ ...enclosure('https://news.test/e.mp3', 'x'), mimeType: null }, enclosure('https://news.test/a.mp4', 'audio/mp4')] }), US)?.kind).toBe('own')
})

test('a summary that is only the title is dropped', () => {
  expect(worthShowing('own', news(), page({ picture: false, summary: 'Bridge Reopens.' }))).toBeNull()
})

test.each([
  ['Wait... it is 1990-2000 now', 'Wait… it is 1990–2000 now.'],
  ['The 5\' gap — closed!', 'the 5′ gap - closed'],
  ['Closed since May, they say', 'Closed since May […]'],
  ['Closed since May', 'closed since may:'],
])('the same words told apart by nothing: %s / %s', (content, summary) => {
  expect(worthShowing('own', news({ content }), page({ picture: false, summary }))).toBeNull()
})

test.each([
  '<img src=x width="0">', '<img src=x style="width:0;height:0">', '<img src=x style="display: none">', '<img src=x width="1.5">',
])('nobody sees this picture: %s', (img) => { expect(pickPage(news({ content: `Text ${img}` }), US)?.kind).toBe('own') })

test.each(['\u200b@ann', '\u2066 #ferns'])('invisible characters hide no name or tag: %s', (text) => {
  expect(pickPage(note(`<a href="https://social.test/x">${text}</a>`), US)).toBeNull()
})

test('a person\'s page is not what a post is about', () => {
  expect(pickPage(note('<a href="https://m.test/@ann">Ann</a> <a href="https://m.test/@bob@n.test/">https://m.test/@bob@n.test/</a>'), US)).toBeNull()
  expect(pickPage(note('<a href="https://m.test/@ann/123">her post</a>'), US)?.asked).toBe('https://m.test/@ann/123')
})

test.each([
  '!['.repeat(100_000), '[a](http://'.repeat(20_000), '![](' .repeat(50_000), `https://a.test/${'.'.repeat(100_000)}a`,
  // 1 MB of what each part of the picture and link patterns could be made to scan again.
  '![a [b] '.repeat(125_000), `![${'a'.repeat(1e6)}`, `![${'[a]'.repeat(333_000)}`, '![](a(b'.repeat(140_000), `![](${'a'.repeat(1e6)}`, '![](<a'.repeat(160_000),
  '![](a "'.repeat(140_000), "![](a '".repeat(140_000), `![](a${' '.repeat(1e6)}`, `![](a "${' '.repeat(1e6)}`, '](a "'.repeat(200_000), `](a${' '.repeat(1e6)}`,
  `https://a.test/${'\\_'.repeat(500_000)}`, `https://a.test/${'&amp;'.repeat(200_000)}`, `[${'\u200b'.repeat(1e6)}](https://a.test/`, '[\u200b](https://a.test/)'.repeat(40_000),
  '.'.repeat(100_000) + 'a', '['.repeat(100_000), 'https://a.test/('.repeat(20_000), 'http://'.repeat(20_000), `> ${' '.repeat(100_000)}`, '\n'.repeat(100_000),
])('huge and hostile markdown costs little: %#', (contentMarkdown) => {
  const t = performance.now()
  pickPage(news({ content: '', contentMarkdown }), US)
  pickPage(note('', { contentMarkdown }), US)
  worthShowing('own', news({ content: contentMarkdown, contentMarkdown }), page({ summary: `${'.'.repeat(2000)}x` }))
  expect(performance.now() - t).toBeLessThan(500)
})

// ---- cards that said nothing, as the first real feeds gave them (2026-12-30) -----------

test.each([
  ['the site\'s name', 'Lemmy', 'submitted by ann to news 84 points | 17 comments'],
  ['where it is', 'Neon Liberalism · Episode', 'They discuss the state of housing in America.'],
  ['the post behind an address', '🔖 https://jane.test/u/jane - Used my own site to fill in my profile. Ask me if you want to test it.', 'Used my own site to fill in my profile. Ask me if you want to test it.'],
  ['title and text in the site\'s frame', 'Listen to Bridge reopens on Le Podkatz. At 23, Marie falls in love with a man who is a father already. Overnight…', 'At 23, Marie falls in love with a man who is a father already. Overnight she has to learn it all.'],
  ['only the title in the frame', 'Listen to Bridge reopens on Le Podkatz.', 'Hosted by Acast. See acast.com/privacy.'],
])('own, the summary is only %s: not shown', (_n, summary, content) => {
  expect(worthShowing('own', news({ content }), page({ summary }))).toEqual({ title: null, summary: null })
  expect(worthShowing('own', news({ content }), page({ summary, picture: false }))).toBeNull()
})

test('own: a note whose title is the beginning of its text', () => {
  const text = 'Used my own site to fill in my profile. If you want to test it, just ask me for an account.'
  expect(worthShowing('own', news({ title: 'Used my own site to fill in my pro', content: text }), page({ summary: `🔖 https://jane.test/u/jane - ${text}`, picture: false }))).toBeNull()
})

test('own: what the page adds to the words of the post is shown', () => {
  for (const [summary, content] of [
    ['On the Déjà vu every time I open a social media feed', 'Comments'],
    ['At 23, Marie falls in love with a father. It took her ten years to find a place.', 'At 23, Marie falls in love with a father.'],
  ]) expect(worthShowing('own', news({ content }), page({ summary }))?.summary).toBe(summary)
  const github = 'An experimental fully GPU-based C compiler. Contribute to kk/gpucc development by creating an account on GitHub.'
  expect(worthShowing('own', news(), page({ summary: github }))?.summary).toBe('An experimental fully GPU-based C compiler.')
  expect(worthShowing('own', news(), page({ summary: 'Attached: 1 image A new release for you all, with many fixes.' }))?.summary).toBe('A new release for you all, with many fixes.')
})

test('a Chinese or Japanese sentence says as much with fewer signs; a brand with a picture stays', () => {
  const summary = '港の橋が二年ぶりに再び開通しました。'
  expect(worthShowing('own', news(), page({ summary }))?.summary).toBe(summary)
  expect(worthShowing('link', note('look'), page({ title: 'Obsidian', summary: null, site: 'obsidian.md' }))).toEqual({ title: 'Obsidian', summary: null })
})

test('link: a site\'s name alone is no title, and what the post says is not said again', () => {
  for (const [title, site] of [['Facebook', 'facebook.com'], ['X', 'x.com'], ['- YouTube', 'youtube.com'], ['dave.podcatch.com', 'dave.podcatch.com']]) {
    expect(worthShowing('link', note('look'), page({ title, summary: null, picture: false, site }))).toBeNull()
    expect(worthShowing('link', note('look'), page({ title, summary: 'A good podcast listen, now.', site }))).toEqual({ title: null, summary: 'A good podcast listen, now.' })
  }
  expect(worthShowing('link', note('look'), page({ title: 'sqlite: the official mirror', summary: 'The official mirror' }))).toEqual({ title: 'sqlite: the official mirror', summary: null })
  const toot = note('Ferns uncurl at night. Pressure in the cells opens the leaf. <a href="https://g.test/f">g.test/f</a>')
  const said = { title: 'Ferns uncurl at night', summary: 'Pressure in the cells opens the leaf.' }
  expect(worthShowing('link', toot, page({ ...said, picture: false }))).toBeNull()
  expect(worthShowing('link', toot, page(said))).toEqual({ title: said.title, summary: null })
})
