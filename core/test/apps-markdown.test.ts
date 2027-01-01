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

test('hostile HTML costs no time', () => {
  const n = 100_000, fill = (s: string) => s.repeat(Math.ceil(n / s.length)).slice(0, n)
  for (const html of [fill('<b>'), fill('<b>x</b>'), `<b>x${' '.repeat(n)}y</b>`, fill('<blockquote>'), fill('<blockquote>x'), fill('<ul><li>x'), fill('<table><tr><td>x'), fill('<tr><td>'), `<table>${fill('<tr><td>x')}`, fill('<hr'), fill('<div '), fill('`'), `<code>${fill('` `` ')}</code>`, `${fill('<blockquote>').slice(0, 50_000)}<pre>${'\n'.repeat(40_000)}x</pre>`, fill('<a href="https://a.example/"><p>x'), fill('<img src="https://a.example/x" alt="[">'), fill('<i><b><del>x<br>')]) {
    const start = performance.now()
    said(html)
    expect(performance.now() - start, html.slice(0, 30)).toBeLessThan(2000)
  }
})
