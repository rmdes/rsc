import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { isId, lostAt, shareIn } from './share.ts'

const ICE = 'https://news.example/ice?a=1&b=2'
const share = (q: Record<string, string>, last?: string) => shareIn(new URLSearchParams(q), last)

test('the address, wherever an app puts it', () => {
	for (const q of [{ url: ICE }, { text: `Look! ${ICE}`, title: 'Ice' }, { title: `Ice ${ICE}` }, { url: '', text: `(${ICE}).` }] as Record<string, string>[]) expect(share(q), JSON.stringify(q)).toEqual({ type: 'bookmark', to: ICE })
})
test('words only, or nothing', () => {
	expect(share({ title: 'Ice', text: ' thick enough ' }, 'like')).toEqual({ type: 'note', text: 'thick enough' })
	expect(share({ title: 'Ice' })).toEqual({ type: 'note', text: 'Ice' })
	expect([share({}), share({ text: ' ', type: 'like' })]).toEqual([null, null])
})
test('the type: as asked, else the last one, else a bookmark', () => {
	expect(share({ url: ICE, type: 'like' }, 'quote')?.type).toBe('like')
	for (const bad of ['', 'x', 'note', '__proto__']) expect([share({ url: ICE, type: bad }, 'quote')?.type, share({ url: ICE, type: bad }, bad)?.type], bad).toEqual(['quote', 'bookmark'])
})
test('an address too long to send is text', () => {
	const long = `https://a.example/${'x'.repeat(3000)}`, wide = `https://a.example/${'冰'.repeat(400)}`
	for (const text of [long, wide]) expect(share({ text })).toEqual({ type: 'note', text })
	expect(share({ url: long })).toBeNull()
})
test('only an id is an id', () => {
	expect(isId(crypto.randomUUID())).toBe(true)
	for (const bad of ['', null, undefined, 'x', `${crypto.randomUUID()}&x=1`, '../login']) expect(isId(bad), String(bad)).toBe(false)
})

test('the servers in front lead to the same address where no worker took a share', () => {
	for (const f of ['cloudron/nginx.conf', 'Caddyfile']) expect(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8'), f).toContain(`"${lostAt()}"`)
})
