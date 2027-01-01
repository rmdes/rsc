// HTML from an app, as markdown (src/apps/markdown.ts).
import { expect, test } from 'vitest'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { markdownOf } from '../src/apps/markdown.ts'

const said = (html: string) => markdownOf(html, 100_000)
// Back to HTML by RSC's own renderer: what readers get.
const shown = (html: string) => renderPostHtml({ content: said(html), source: 'local' }).replace(/\n/g, '')

test('bold, italic and links', () => {
  expect(said('<p>This post has <b>bold</b> and <i>italic</i> text.</p>')).toBe('This post has **bold** and *italic* text.')
  expect(said('<p><strong>Both <em>of them</em></strong>, <b> spaces </b>and <b><a href="https://a.example/">a link</a></b></p>')).toBe('**Both *of them***, **spaces** and **[a link](https://a.example/)**')
  expect(said('<b><p>One</p><p>Two</p></b><b></b>')).toBe('**One**\n\n**Two**')
  expect(said('<p>See https://a.example/x and <a href="https://a.example/x">https://a.example/x</a> <s>gone</s></p>')).toBe('See https://a.example/x and https://a.example/x ~~gone~~')
  expect(said('<a href="https://a.example/"><h2>Title</h2><p>Words</p></a>')).toBe('## [Title](https://a.example/)\n\n[Words](https://a.example/)')
  expect(said('<a href="https://a.example/"><img src="https://a.example/p (1).jpg" alt="A [b] | c"></a>')).toBe('[![A \\[b\\] \\| c](https://a.example/p%20%281%29.jpg)](https://a.example/)')
})

test('headings, quotes, lists, code and tables are still there when RSC shows the post', () => {
  for (const html of [
    '<h1>A</h1><p>x</p><h2>B <em>c</em></h2><h3>C</h3><h4>D</h4>',
    '<blockquote><p>One</p><p>Two</p></blockquote><p>after</p><blockquote><p>Other</p></blockquote>',
    '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><p>x</p><ol><li>one</li><li>two</li></ol>',
    '<p>Use <code>a `b` *c* &lt;d&gt;</code> here</p>',
    '<pre><code>if (a) {\n  b = "*"\n\n}</code></pre><p>x</p>',
    '<blockquote><p>q</p><pre><code>x\ny</code></pre><ul><li>z</li></ul></blockquote>',
    '<table><thead><tr><th>Name</th><th>N</th></tr></thead><tbody><tr><td>a <strong>b</strong></td><td>1 | 2</td></tr><tr><td></td><td><code>p|q</code></td></tr></tbody></table><p>x</p>',
  ]) expect(shown(html), said(html)).toBe(html.replace(/\n/g, ''))
  expect(said('<pre><code class="language-js">a\n```\nb</code></pre>')).toBe('````js\na\n```\nb\n````')
})

test('blocks the sanitizer does not know still stand apart', () => {
  expect(said('<div>One</div><div>Two<br>three</div><hr><h5>Small</h5><figure><img src="https://a.example/p.jpg" alt=""><figcaption>Cap</figcaption></figure>')).toBe('One\n\nTwo\nthree\n\n---\n\n#### Small\n\n![](https://a.example/p.jpg)\n\nCap')
  expect(said('<h2>One<br>line</h2><script>x</script><p>&lt;b&gt; and 1 &lt; 2</p>')).toBe('## One line\n\n\\<b> and 1 < 2')
})

test('what editors write comes out as it was seen', () => {
  for (const [html, want] of [
    // A space that does not break is a space.
    ['<p>Hello&nbsp;<strong>world</strong>&nbsp;and, see&nbsp;<a href="https://a.example/">this</a>, 10&nbsp;%</p>', '<p>Hello\u00a0<strong>world</strong>\u00a0and, see\u00a0<a href="https://a.example/" rel="noreferrer">this</a>, 10\u00a0%</p>'],
    // Google Docs puts a bold that is none around everything.
    ['<b style="font-weight:normal;" id="docs-internal-guid-1"><p>One</p><ul><li><p>x <b>y</b></p></li></ul></b><p>z</p>', '<p>One</p><ul><li>x <strong>y</strong></li></ul><p>z</p>'],
    ['<pre><div>a = 1</div><div>b = 2</div></pre>', '<pre><code>a = 1|b = 2</code></pre>'],
    ['<table><tr><td colspan="2">Head</td></tr><tr><td>b</td><td>c</td></tr></table>', '<table><thead><tr><th>Head</th><th></th></tr></thead><tbody><tr><td>b</td><td>c</td></tr></tbody></table>'],
    ['<table><tr><td><table><tr><td>in1</td><td>in2</td></tr></table></td><td><a href="http://a.example/a|b">L</a></td></tr></table>', '<table><thead><tr><th>in1 in2</th><th><a href="http://a.example/a%7Cb" rel="noreferrer">L</a></th></tr></thead></table>'],
    ['<iframe width="5" src="//www.youtube.com/embed/x"></iframe><video><source src="https://a.example/v.mp4"></video>', '<p><a href="https://www.youtube.com/embed/x" rel="noreferrer">https://www.youtube.com/embed/x</a></p><p><a href="https://a.example/v.mp4" rel="noreferrer">https://a.example/v.mp4</a></p>'],
    // Where bold words touch others, markdown needs a space.
    ['<p><strong>Note:</strong>text, hey!<a href="https://a.example/">link</a></p>', '<p><strong>Note:</strong> text, hey!<a href="https://a.example/" rel="noreferrer">link</a></p>'],
  ]) expect(renderPostHtml({ content: said(html), source: 'local' }).replace(/(<code>[^<]*?)\n(?=[^<])/, '$1|').replace(/\n/g, ''), said(html)).toBe(want)
  // Words that look like markdown are words.
  for (const words of ['***', '2027. A year', '1) x', '```', '# no', '&gt; no', '- no', '+ no', '*no* `no` [x](y)', '---', '===', '~~~', '| a |', '5 * 3', 'a_b @ann_b #tag_x']) expect(shown(`<p>${words}</p>`), said(`<p>${words}</p>`)).toBe(`<p>${words}</p>`)
  expect(said('<p>[a]: x</p><p>a<br>---</p><p>https://a.example/a*b_c</p>')).toBe('\\[a]: x\n\na\n\\---\n\nhttps://a.example/a*b_c')
  expect(() => said('<p>x</p><img src="/a.jpg">')).toThrow('Upload it first')
})

test('hostile HTML costs no time', () => {
  const n = 100_000, fill = (s: string) => s.repeat(Math.ceil(n / s.length)).slice(0, n)
  for (const html of [fill('<b>'), fill('<b>x</b>'), `<b>x${' '.repeat(n)}y</b>`, fill('<blockquote>'), fill('<blockquote>x'), fill('<ul><li>x'), fill('<table><tr><td>x'), fill('<tr><td>'), `<table>${fill('<tr><td>x')}`, fill('<hr'), fill('<div '), fill('`'), `<code>${fill('` `` ')}</code>`, `${fill('<blockquote>').slice(0, 50_000)}<pre>${'\n'.repeat(40_000)}x</pre>`, fill('<a href="https://a.example/"><p>x'), fill('<img src="https://a.example/x" alt="[">'), fill('<i><b><del>x<br>'), fill('<b font-weight:'), fill('<video src="'), fill('<table>'), fill('<pre><p>'), fill('!<a>'), fill('[a]('), fill('https://')]) {
    const start = performance.now()
    said(html)
    expect(performance.now() - start, html.slice(0, 30)).toBeLessThan(2000)
  }
})
