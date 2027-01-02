import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions, load } from './+page.server.ts'

vi.mock('$app/state', () => ({ page: { data: {} } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ invalidateAll: async () => {} }))
const { default: Page } = await import('./+page.svelte')

const T = '2026-12-29T00:00:00.000Z'
const item = {
	id: 'w1', postId: 'p1', page: 'https://jane.example/answer', site: 'jane.example', kind: 'reply', authorName: 'Jane',
	authorUrl: 'https://jane.example/', content: '<p>Good <a href="https://shop.example">bread</a></p>', publishedAt: T, changedAt: T, state: 'waiting', decidedByAdmin: false,
	postText: 'What do you **bake**?', ownerHandle: 'ann'
}
const settings = { mode: 'accept', siteOn: true, rules: [] as object[], waiting: 1 }
const NOTHING = { mode: 'show', count: 0, waiting: [], shown: [], removed: [], blocked: [] }
const cookies = (value = 's') => ({ getAll: () => (value ? [{ name: 'rsc.session_token', value }] : []) })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const visit = (query = '', o: { items?: object[]; me?: object | null; cookie?: string; settings?: object; nextCursor?: string; there?: [unknown, number?] } = {}) => {
	const fetch = vi.fn(async (url: string) => url.includes('/me/networks') ? json(...(o.there ?? [NOTHING])) : json(url.includes('/settings') ? { ...settings, ...o.settings } : { items: o.items ?? [item], nextCursor: o.nextCursor ?? null }))
	const me = o.me === undefined ? { isAnonymous: false } : o.me
	return { fetch, data: load({ fetch, url: new URL(`http://x/responses${query}`), cookies: cookies(o.cookie), parent: async () => ({ me, registrationOpen: true }) } as never) as Promise<object> }
}
const show = async (query = '', o: Parameters<typeof visit>[1] = {}, form: unknown = null) => render(Page, { props: { data: { registrationOpen: true, ...(await visit(query, o).data) }, form } } as never).body

const post = (fields: Record<string, string>, answer: () => Response = () => json({ ok: true })) => {
	const fetch = vi.fn(async (_url: string, _init: RequestInit) => answer())
	const event = { request: new Request('http://x/responses', { method: 'POST', body: new URLSearchParams(fields) }), fetch, url: new URL('http://x/responses'), cookies: cookies() }
	const sent = () => fetch.mock.calls.map(([url, init]) => [init.method, new URL(url).pathname, init.body ? JSON.parse(String(init.body)) : undefined])
	return { event: event as never, sent }
}
const seen = (over: object = {}) => JSON.stringify({ id: 'w1', changedAt: T, name: 'Jane', site: 'jane.example', named: true, reach: 'later', ...over })

test('without a session to the login page; a guest reads a sentence and nothing is asked of core', async () => {
	await expect(visit('', { cookie: '' }).data).rejects.toMatchObject({ status: 303, location: '/login' })
	await expect(visit('', { me: null }).data).rejects.toMatchObject({ status: 303, location: '/login' })
	const guest = visit('', { me: { isAnonymous: true } })
	await guest.data
	expect(guest.fetch).not.toHaveBeenCalled()
	const html = await show('', { me: { isAnonymous: true } })
	expect(html).toContain('for registered members')
	expect(html).not.toContain('<form')
})

test('the tab, the place in the list and nothing else goes to core', async () => {
	const asked = async (query: string) => { const v = visit(query); await v.data; return v.fetch.mock.calls.map(([u]) => u.slice(u.indexOf('/me/'))).sort() }
	expect(await asked('')).toEqual(['/me/networks/answers', '/me/webmentions/settings', '/me/webmentions?state=waiting'])
	expect(await asked('?state=hidden&cursor=c%261&owner=u2&q=bob')).toEqual(['/me/networks/answers', '/me/webmentions/settings', '/me/webmentions?state=hidden&cursor=c%261'])
	expect(await asked('?state=gone')).toEqual(['/me/networks/answers', '/me/webmentions/settings', '/me/webmentions?state=waiting'])
})

test.each(['waiting', 'hidden'])('%s: the text is plain, without links, and the address is written out', async (state) => {
	const html = await show(`?state=${state}`, { items: [{ ...item, state, content: '<p>Good <a href="https://shop.example">bread</a><img src="https://t.example/x.gif"></p><script>x</script>' }] })
	expect(html).toMatch(/class="text[^>]*>Good bread/)
	expect(html).toContain('https://jane.example/answer')
	expect([...html.matchAll(/<a[^>]*href="(?!\/|\?)([^"]*)"/g)]).toEqual([])
	expect(html).not.toMatch(/<img|<script/)
	expect(html).toMatch(/<a[^>]* href="\/post\/p1"[^>]*>[^<]*bake/)
})

test('the raw text of a stranger never reaches the browser', async () => {
	expect(JSON.stringify(await visit().data)).not.toContain('<p>')
})

test('shown: the page is a link, if it is one a browser may follow', async () => {
	expect(await show('?state=shown')).toMatch(/<a href="https:\/\/jane\.example\/answer" rel="nofollow noopener"[^>]*>https:\/\/jane\.example\/answer<\/a>/)
	const bad = await show('?state=shown', { items: [{ ...item, page: 'javascript:alert(1)' }] })
	expect(bad).toContain('javascript:alert(1)')
	expect(bad).not.toContain('href="javascript')
})

test('hostile names, texts and addresses are escaped everywhere', async () => {
	const evil = '"><img src=x onerror=alert(1)>'
	for (const state of ['waiting', 'shown', 'hidden']) {
		const html = await show(`?state=${state}`, {
			items: [{ ...item, authorName: evil, page: `https://a.example/${evil}`, site: evil, authorUrl: `https://a.example/${evil}`, content: '&lt;img src=x&gt;', postText: '&lt;img src=y&gt;' }],
			settings: { rules: [{ id: 1, byAdmin: false, action: 'block', covers: 'person', site: '', authorUrl: evil, createdAt: T }] }
		})
		expect(html).not.toContain('<img')
	}
	expect(await show('', {}, { at: 'list', done: evil })).not.toContain('<img')
})

const verbs = (html: string) => [...html.slice(html.indexOf('class="responses'), html.indexOf('Blocked and allowed')).matchAll(/<button[^>]*value="([^"]+)"/g)].map((m) => m[1])
test('what each list offers', async () => {
	expect(verbs(await show())).toEqual(['approve', 'hide', 'block-person', 'block-site'])
	expect(verbs(await show('?state=shown'))).toEqual(['hide', 'block-person', 'block-site'])
	expect(verbs(await show('?state=hidden'))).toEqual(['show'])
	expect(verbs(await show('', { items: [{ ...item, authorUrl: '' }] }))).toEqual(['approve', 'hide', 'block-site'])
})

test('an administrator’s decision is named, and only the blocks stay', async () => {
	const items = [{ ...item, decidedByAdmin: true }]
	const shown = await show('?state=shown', { items })
	expect(shown).toContain('Decided by an administrator')
	expect(verbs(shown)).toEqual(['block-person', 'block-site'])
	expect(verbs(await show('?state=hidden', { items }))).toEqual([])
	expect(await show('?state=shown')).not.toContain('Decided by an administrator')
})

test('both blocks take a second step; every control says whom it concerns', async () => {
	const html = await show('', { settings: { rules: [{ id: 7, byAdmin: false, action: 'allow', covers: 'person', site: 'bob.example', authorUrl: 'bob.example/me', createdAt: T }] } })
	const gates = html.split('class="confirm-gate').slice(1).map((g) => g.slice(0, g.indexOf('</details>')))
	expect(gates.map((g) => g.match(/value="(block[^"]*)"/)![1])).toEqual(['block-person', 'block-site', 'block'])
	for (const name of ['Approve Jane, jane.example', 'Hide Jane, jane.example', 'Block person Jane, jane.example', 'Confirm block person Jane, jane.example',
		'Block site jane.example', 'Confirm block site jane.example', 'Remove the permission for bob.example/me on bob.example']) expect(html).toContain(`aria-label="${name}"`)
	expect(await show('?state=hidden')).toContain('aria-label="Show Jane, jane.example"')
})

test.each([
	['accept', true, 'Approve shows an interaction and everything else from that sender, now and later. What is hidden stays hidden.', 'later'],
	['hold', true, 'Approve shows only that interaction: you hold everything else. The sender is remembered as allowed.', 'one'],
	['off', true, 'Approve shows an interaction and what else waits from that sender. New ones are not taken while interactions are off.', 'now'],
	['accept', false, 'Approve shows an interaction and what else waits from that sender. New ones are not taken while interactions are off.', 'now'],
	['hold', false, 'Approve shows only that interaction: you hold everything else. The sender is remembered as allowed.', 'one']
])('what Approve does with %s, site on %s, once above the list', async (mode, siteOn, words, reach) => {
	const html = await show('', { items: [item, { ...item, id: 'w2' }], settings: { mode, siteOn } })
	expect(html.split(words)).toHaveLength(2)
	expect(html.indexOf(words)).toBeLessThan(html.indexOf('class="responses'))
	expect(html).toContain(`&quot;reach&quot;:&quot;${reach}&quot;`)
	expect(await show('?state=shown', { settings: { mode, siteOn } })).not.toContain(words)
	expect(await show('', { items: [], settings: { mode, siteOn } })).not.toContain(words)
})

test.each(['waiting', 'shown', 'hidden'])('%s: where the text leads and its pictures are written out, as they will be shown', async (state) => {
	const content = '<p>Look <a href="https://shop.example/?a=1&amp;b=2">here</a>, <a href="https://shop.example/?a=1&amp;b=2">here</a> and <a href="javascript:alert(1)">there</a>.</p><a href="https://b\u00fccher.example/"></a><img src="https://pics.example/x.gif"><img src="data:image/png;base64,AA"><iframe src="https://frame.example/"></iframe>'
	const html = await show(`?state=${state}`, { items: [{ ...item, content }] })
	const part = (label: string) => html.slice(html.indexOf(label)).split('</ul>')[0].match(/(?<=<li[^>]*>)[^<]+/g)
	expect(part('Links to:')).toEqual(['https://shop.example/?a=1&amp;b=2', 'https://xn--bcher-kva.example/'])
	expect(part('Pictures:')).toEqual(['https://pics.example/x.gif'])
	expect(html).not.toMatch(/<img|href="https:\/\/shop|javascript|frame\.example/)
})

test('an answer that is only a picture does not look empty; one without either says nothing', async () => {
	const html = await show('', { items: [{ ...item, content: '<img src="https://pics.example/x.gif">' }] })
	expect(html).toContain('https://pics.example/x.gif')
	expect(html).not.toContain('Links to:')
	expect(await show('', { items: [{ ...item, content: 'hi' }] })).not.toMatch(/Links to:|Pictures:/)
})

test.each([['Links to:', (i: number) => `<a href="https://a.example/${i}">x</a>`], ['Pictures:', (i: number) => `<img src="https://a.example/${i}">`]])('%s ten addresses at once, the others one click away', async (label, tag) => {
	const list = async (n: number) => {
		const html = await show('', { items: [{ ...item, content: Array.from({ length: n }, (_, i) => tag(i + 1)).join('') }] })
		return html.slice(html.indexOf(label), html.indexOf('Page:'))
	}
	const [first, rest] = (await list(13)).split(/<details[^>]*><summary[^>]*>Show 3 more<\/summary>/)
	expect(first).toContain('https://a.example/10<')
	expect(first).not.toContain('https://a.example/11<')
	for (const i of [11, 12, 13]) expect(rest).toContain(`https://a.example/${i}<`)
	expect(await list(10)).not.toContain('<details')
})

test('an address cannot borrow another name with a user name and password', async () => {
	const html = await show('', { items: [{ ...item, content: '<a href="https://google.example@evil.example/">a</a><a href="https://u:p@evil.example/">b</a><img src="https://google.example@evil.example/x.gif">' }] })
	expect(html).not.toMatch(/google\.example|u:p/)
	expect(html.split('https://evil.example/<')).toHaveLength(2)
	expect(html).toContain('https://evil.example/x.gif<')
})

test('the text is the one that will be shown: what the sanitizer drops is not in it', async () => {
	expect(await show('', { items: [{ ...item, content: 'a<script>evil()</script><style>x{}</style> b' }] })).not.toMatch(/evil|x\{/)
})

test('a long text starts, breaks at a word, and can be read to the end', async () => {
	const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ')
	const html = await show('', { items: [{ ...item, content: words }] })
	const [start, rest] = [html.match(/<p class="text[^>]*>([^<]*)</)![1], html.match(/Show the whole text<\/summary>\s*<p[^>]*>([^<]*)</)![1]]
	expect(start.length).toBeLessThanOrEqual(501)
	expect(`${start.replace('…', '')} ${rest}`).toBe(words)
	expect(await show('', { items: [{ ...item, content: 'x'.repeat(500) }] })).not.toContain('Show the whole text')
	expect(await show('', { items: [{ ...item, content: '\u{1F35E}'.repeat(600) }] })).not.toContain('\uFFFD')
})

test('the excerpt of the post is plain text', async () => {
	expect(await show()).toContain('>What do you bake?</a>')
})

test('the answer can take the focus, and every form without JavaScript leads to it', async () => {
	expect(await show('', {}, { at: 'list', done: 'Hidden.' })).toMatch(/<p id="said" tabindex="-1"[^>]*role="status"[^>]*>Hidden\.</)
	expect(await show('', {}, { at: 'rules', error: 'No.' })).toMatch(/<p id="said" tabindex="-1"[^>]*role="alert"[^>]*>No\.</)
	const actions = [...(await show('', { settings: { rules: [{ id: 1, action: 'allow', covers: 'site', site: 'a.example', authorUrl: '', createdAt: T }] } })).matchAll(/action="([^"]*)"/g)].map((m) => m[1])
	expect(actions.map((a) => a.split('&')[0])).toEqual(['?/mode', '?/act', '?/removeRule', '?/addRule'])
	for (const a of actions) expect(a).toMatch(/#said$/)
})

test('empty lists say so; older ones by link; the tabs are links with the number waiting', async () => {
	expect(await show('', { items: [], settings: { waiting: 0 } })).toContain('Nothing is waiting.')
	expect(await show('?state=shown', { items: [] })).toContain('Nothing is shown yet.')
	expect(await show('?state=hidden', { items: [] })).toContain('Nothing is hidden.')
	const html = await show('?state=shown', { nextCursor: 'c&2' })
	expect(html).toContain('href="?state=shown&amp;cursor=c%262#websites"')
	expect(html).toMatch(/href="\?state=waiting#websites"[^>]*>Waiting \(1\)</)
	expect(html).toMatch(/href="\?state=shown#websites" aria-current="page"/)
})

test('a form keeps the tab and the place, so that it works without JavaScript', async () => {
	const html = await show('?state=shown&cursor=c1')
	expect(html).toContain('action="?/act&amp;state=shown&amp;cursor=c1#said"')
})

test.each([
	['approve', 'Shown. Later interactions from Jane on jane.example appear directly.'],
	['hide', 'Hidden: the interaction from Jane on jane.example.'],
	['show', 'Shown: the interaction from Jane on jane.example.'],
	['block-person', 'Blocked Jane. Their interactions are hidden.'],
	['block-site', 'Blocked jane.example. Interactions from it are hidden.']
])('%s is sent with the time that was seen, and answered with a line', async (verb, done) => {
	const { event, sent } = post({ response: seen(), verb })
	expect(await actions.act(event)).toEqual({ at: 'list', done })
	expect(sent()).toEqual([['POST', '/me/webmentions/w1', { action: verb, changedAt: T }]])
})

test('approve while new ones are not taken', async () => {
	expect(await actions.act(post({ response: seen({ reach: 'now' }), verb: 'approve' }).event)).toMatchObject({ done: 'Shown, with what else waited from Jane on jane.example.' })
	expect(await actions.act(post({ response: seen({ reach: 'toString' }), verb: 'approve' }).event)).toMatchObject({ done: 'Shown: the interaction from Jane on jane.example.' })
})

test('approve says no more than is so: held members, pages without an author', async () => {
	expect(await actions.act(post({ response: seen({ reach: 'one' }), verb: 'approve' }).event)).toMatchObject({ done: 'Shown: the interaction from Jane on jane.example.' })
	expect(await actions.act(post({ response: seen({ named: false }), verb: 'approve' }).event)).toMatchObject({ done: 'Shown. Later interactions from pages without an author on jane.example appear directly.' })
})

test('nothing is sent without a button or without the time that was seen', async () => {
	for (const fields of [{ response: seen() }, { response: seen(), verb: '' }, { response: seen(), verb: 'delete' }, { response: seen({ changedAt: undefined }), verb: 'hide' }, { response: 'x', verb: 'hide' }, { response: 'null', verb: 'hide' }, { verb: 'hide' }]) {
		const { event, sent } = post(fields as Record<string, string>)
		expect(await actions.act(event)).toMatchObject({ status: 400 })
		expect(sent()).toEqual([])
	}
})

test.each([
	['changed', 'This interaction changed. Look again.'],
	['admin', 'Decided by an administrator.'],
	['blocked-by-you', 'You block this sender. Lift the block first.'],
	['blocked-by-admin', 'An administrator blocks this sender.'],
	['blocked-by-member', 'This member blocks this sender.']
])('409 %s in words, at the top and beside the response', async (code, error) => {
	const res = await actions.act(post({ response: seen(), verb: 'show' }, () => json({ error: code }, 409)).event)
	expect(res).toMatchObject({ status: 409, data: { at: 'list', id: 'w1', error } })
	const html = await show('?state=hidden', {}, (res as { data: object }).data)
	expect(html.split(error)).toHaveLength(3)
})

test('no answer from core, a response that is gone, a session that ended', async () => {
	const act = (answer: () => Response) => actions.act(post({ response: seen(), verb: 'hide' }, answer).event)
	expect(await act(() => { throw new TypeError('fetch failed') })).toMatchObject({ status: 500, data: { error: 'The server could not be reached. Try again in a moment.' } })
	expect(await act(() => json({ error: 'unknown' }, 404))).toMatchObject({ status: 404, data: { error: 'This interaction is gone.' } })
	await expect(act(() => json({ error: 'unauthorized' }, 401))).rejects.toMatchObject({ status: 303, location: '/login' })
})

test('a typed site is allowed or blocked; Enter alone does neither, and a refusal keeps what was typed', async () => {
	for (const [verb, done] of [['allow', 'Allowed z.example.'], ['block', 'Blocked z.example. Interactions from it are hidden.']]) {
		const { event, sent } = post({ site: ' z.example ', verb })
		expect(await actions.addRule(event)).toEqual({ at: 'rules', done })
		expect(sent()).toEqual([['POST', '/me/webmentions/rules', { action: verb, site: 'z.example' }]])
	}
	expect(await actions.addRule(post({ site: 'https://Z.example/x', verb: 'allow' }).event)).toMatchObject({ done: 'Allowed z.example.' })
	expect(await actions.addRule(post({ site: 'www.z.example', verb: 'allow' }).event)).toMatchObject({ done: 'Allowed z.example.' }) // as core stores it
	const enter = post({ verb: '', site: 'z.example' })
	expect(await actions.addRule(enter.event)).toMatchObject({ status: 400, data: { at: 'rules', site: 'z.example' } })
	expect(enter.sent()).toEqual([])
	const refused = await actions.addRule(post({ site: 'nodot', verb: 'block' }, () => json({ error: 'enter a site, such as example.com' }, 400)).event)
	expect(refused).toMatchObject({ status: 400, data: { error: 'enter a site, such as example.com', site: 'nodot' } })
	const html = await show('', {}, (refused as { data: object }).data)
	expect(html).toContain('value="nodot"')
	const form = html.slice(html.indexOf('?/addRule'))
	expect(form.match(/<button[^>]*>/)![0]).toMatch(/^(?!.*disabled).*value=""/) // what Enter presses
})

test('senders: each rule in words, removable by its number', async () => {
	const rule = { byAdmin: false, site: '', authorUrl: '', createdAt: T }
	const html = await show('', { settings: { rules: [
		{ ...rule, id: 1, action: 'allow', covers: 'person', site: 'a.example', authorUrl: 'a.example/al' }, { ...rule, id: 2, action: 'allow', covers: 'person', site: 'b.example' },
		{ ...rule, id: 3, action: 'allow', covers: 'site', site: 'c.example' }, { ...rule, id: 4, action: 'block', covers: 'person', authorUrl: 'd.example/di' }, { ...rule, id: 5, action: 'block', covers: 'site', site: 'e.example' }] } })
	for (const words of ['a.example/al on a.example', 'pages without an author on b.example', 'everyone on c.example', 'd.example/di on every site', 'e.example and every host under it']) expect(html).toContain(`>${words}<`)
	expect(await show()).toContain('No rules yet.')
	expect(await show()).not.toContain('allowed sites wait too')
	expect(await show()).not.toContain('members who accept')
	expect(await show('', { settings: { mode: 'hold' } })).toContain('allowed sites wait too')
	const { event, sent } = post({ id: '4', what: 'the block on d.example/di on every site' })
	expect(await actions.removeRule(event)).toEqual({ at: 'rules', done: 'Removed the block on d.example/di on every site.' })
	expect(sent()).toEqual([['DELETE', '/me/webmentions/rules/4', undefined]])
	expect(await actions.removeRule(post({ id: '4', what: '' }, () => json({ error: 'unknown rule' }, 404)).event)).toMatchObject({ status: 404, data: { at: 'rules', error: 'That rule is already gone.' } })
})

test('new responses: the choice is shown and saved, also while the site is off', async () => {
	expect(await show('', { settings: { mode: 'hold' } })).toMatch(/<option value="hold" selected/)
	expect(await show('', { settings: { siteOn: false } })).toContain('off for the whole site')
	expect(await show()).not.toContain('off for the whole site')
	const { event, sent } = post({ mode: 'off' })
	expect(await actions.mode(event)).toEqual({ at: 'mode', done: 'Saved.' })
	expect(sent()).toEqual([['PUT', '/me/webmentions/settings', { mode: 'off' }]])
	expect(await actions.mode(post({}, () => json({ error: 'mode invalid' }, 400)).event)).toMatchObject({ status: 400, data: { at: 'mode' } })
})

test('the author\'s address is written out; only among the shown ones it is a link', async () => {
	const items = [{ ...item, authorName: 'Jane', authorUrl: 'https://shop.example/jane' }]
	for (const state of ['waiting', 'hidden']) {
		const html = await show(`?state=${state}`, { items })
		expect(html).toMatch(/Author: (<!--.*?-->)*https:\/\/shop\.example\/jane/)
		expect(html).not.toContain('href="https://shop.example')
	}
	expect(await show('?state=shown', { items })).toMatch(/Author: (<!--.*?-->)*<a href="https:\/\/shop\.example\/jane" rel="nofollow noopener"/)
	expect(await show('?state=shown', { items: [{ ...item, authorUrl: 'javascript:alert(1)' }] })).not.toContain('href="javascript')
	expect(await show('', { items: [{ ...item, authorUrl: '' }] })).not.toContain('Author:')
})

test('the questions before a block speak of responses, not of what feeds bring', async () => {
	const questions = [...(await show()).matchAll(/class="consequence[^>]*>([^<]*(?:<!--.*?-->[^<]*)*)/g)].map((m) => m[1].replace(/<!--.*?-->/g, ''))
	expect(questions).toEqual([
		'Hide every interaction from Jane (https://jane.example/), on every site, and drop what they send later? What comes by feed stays. Lifting the block does not bring anything back.',
		'Hide every interaction from jane.example and every host under it, and drop what they send later? What comes by feed stays. Lifting the block does not bring anything back.',
		'Hide every interaction from this site, and drop what it sends later? What comes by feed stays.'
	])
})

test('taking a text apart writes nothing to the log', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	await visit().data
	expect(warn).not.toHaveBeenCalled()
	warn.mockRestore()
})

test('the four parts in their order, and each choice says for what it is', async () => {
	const html = (await show('', { me: { isAnonymous: false, networks: ['mastodon'] }, settings: { waiting: 1 } })).replace(/<!--.*?-->/g, '')
	expect([...html.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) => m[1].replace(/<[^>]*>/g, '').trim())).toEqual(['New interactions', 'From websites', 'From Mastodon and Bluesky', 'Blocked and allowed'])
	expect([...html.matchAll(/<label for="(mode[^"]*)"[^>]*>([\s\S]*?)<\/label>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, '').trim()])).toEqual([['mode', 'From websites'], ['mode-there', 'From Mastodon and Bluesky']])
	expect([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual([...new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))].sort())
})
