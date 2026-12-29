import { test, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { render } from 'svelte/server'
import MetaTags from './MetaTags.svelte'
import type { PageMeta } from './types.ts'

const site = { name: 'River', description: 'About us', imageUrl: null as string | null }
const head = (meta: PageMeta | undefined, url = 'https://rsc.test/post/p1', s = site) => render(MetaTags, { props: { meta, site: s, url: new URL(url) } }).head
const all = (html: string, key: string) => [...html.matchAll(new RegExp(`<(?:meta|link)[^>]*"${key}"[^>]*>`, 'g'))].map((m) => m[0])

test('a page without its own values shows the site, each tag exactly once', () => {
	const h = head(undefined, 'https://rsc.test/login?next=/x')
	for (const k of ['description', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt', 'og:type', 'og:site_name', 'twitter:card', 'canonical']) expect(all(h, k), k).toHaveLength(1)
	expect(all(h, 'og:title')[0]).toContain('content="River"')
	expect(all(h, 'og:url')[0]).toContain('content="https://rsc.test/login"')
	expect(all(h, 'og:image')[0]).toContain('https://rsc.test/site-card.jpg')
	expect(all(h, 'og:image:width')).toHaveLength(1)
	expect(all(h, 'robots')).toHaveLength(0)
})

test('a remote post: our address for sharing, the original for search', () => {
	const h = head({ title: 't', ogTitle: 'T', description: 'D', type: 'article', image: '/post/p1/card.jpg?v=1', alt: 'A', canonical: 'https://ann.test/1' })
	expect(all(h, 'og:url')[0]).toContain('https://rsc.test/post/p1')
	expect(all(h, 'canonical')[0]).toContain('https://ann.test/1')
	expect(all(h, 'og:image')[0]).toContain('https://rsc.test/post/p1/card.jpg?v=1')
})

test('older pages have no canonical; an admin image has no size; noindex is written', () => {
	expect(all(head(undefined, 'https://rsc.test/?before=x'), 'canonical')).toHaveLength(0)
	const h = head({ title: 't', noindex: true }, 'https://rsc.test/', { ...site, imageUrl: 'https://img.test/a.png' })
	expect(all(h, 'og:image')[0]).toContain('https://img.test/a.png')
	expect(all(h, 'og:image:width')).toHaveLength(0)
	expect(all(h, 'robots')).toHaveLength(1)
})

test('hostile text cannot leave its attribute', () => {
	const h = head({ title: 't', ogTitle: '"><script>alert(1)</script>', description: '</script><img src=x>' })
	expect(h).not.toContain('<script>')
	expect(h).not.toContain('"><')
})

test('no other component writes preview tags', () => {
	const src = fileURLToPath(new URL('..', import.meta.url))
	const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.svelte'))
	const writers = files.filter((f) => /og:|twitter:|rel="canonical"|name="description"/.test(readFileSync(src + f, 'utf8')))
	expect(writers).toEqual(['lib/MetaTags.svelte'])
})
