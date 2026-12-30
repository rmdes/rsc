import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions, load } from './+page.server.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
const { default: Page } = await import('./+page.svelte')

const entry = { id: 'u1', handle: 'new', displayName: 'New Person', email: 'n@x.test', isGuest: false, banDomain: 'x.test', createdAt: '2026-12-28T00:00:00.000Z',
  profile: { bio: '', role: '', pronouns: '', place: '', links: [], picture: null, updatedAt: '2026-12-28T01:00:00.000Z' },
  posts: [{ id: 'h1', content: 'hi', inReplyToId: null, createdAt: '2026-12-28T00:00:00.000Z' }] }
const event = (fields: [string, string][], fetch: ReturnType<typeof vi.fn>) => ({
  request: new Request('http://x/admin/review', { method: 'POST', body: new URLSearchParams([['verb', 'go'], ...fields]) }),
  fetch, url: new URL('http://x/admin/review'), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
})

test('the page carries what was shown, and works as plain forms', () => {
  const { body } = render(Page, { props: { data: { items: [entry], total: 1, nextCursor: null, who: '', cursor: undefined }, form: null } } as never)
  expect(body).toContain('n@x.test')
  const value = JSON.stringify({ id: 'u1', handle: 'new', displayName: 'New Person', postIds: ['h1'], profileUpdatedAt: '2026-12-28T01:00:00.000Z' }).replaceAll('"', '&quot;')
  expect(body).toContain(value)
  expect(body).toContain('Also block everyone at x.test')
})

test('a waiting post is shown as plain text: no image loads, and a link shows where it goes', async () => {
  const content = '<img src=x> [a](https://b.test) **b**'
  const fetch = vi.fn(async () => new Response(JSON.stringify({ items: [{ ...entry, posts: [{ ...entry.posts[0], content, inReplyToId: 'p9' }] }], total: 1, nextCursor: null })))
  const data = await load({ fetch, url: new URL('http://x/admin/review'), cookies: { getAll: () => [] } } as never)
  const { body } = render(Page, { props: { data, form: null } } as never)
  expect(body).toContain('&lt;img src=x> [a](https://b.test) **b**</pre>')
  expect(body).not.toContain('<img')
  expect(body).toContain('aria-label="Waiting post 1 by @new"')
  expect(body).toMatch(/<pre class="held-text"[^>]*tabindex="0"/)
})

// Enter submits a form's first button, so the domain box may not share a form with "Confirm delete".
const formOf = (body: string, action: string) => body.split('<form').find((f) => f.includes(`action="?/${action}"`))!.split('</form>')[0]
test('"Delete and ban" is its own form, with the domain box; the delete form has neither', () => {
  const { body } = render(Page, { props: { data: { items: [entry], total: 1, nextCursor: null, who: '', cursor: undefined }, form: null } } as never)
  const del = formOf(body, 'remove')
  expect(del).toContain('Confirm delete')
  expect(del).not.toContain('name="domain"')
  expect(del).not.toContain('?/ban')
  const ban = formOf(body, 'ban')
  expect(ban).toContain('class="confirm-gate')
  expect(ban).toContain('name="domain"')
  expect(ban).toContain('name="person"')
  expect(ban.match(/<button[^>]*value="go"/g)).toHaveLength(1)
})

const page = (items: unknown[], form: unknown = null) =>
  render(Page, { props: { data: { items, total: items.length, nextCursor: null, who: '', cursor: undefined }, form } } as never).body

test('a waiting person’s profile is shown as text: links do not click, only core’s picture loads', () => {
  const profile = { bio: 'One <b>two</b>\n[x](https://bio.test)', role: '<i>Baker</i>', pronouns: 'she/her', place: 'Ghent',
    links: ['https://ann.test/<script>', 'https://xn--bcher-kva.test/me?a=1'], picture: 'data:image/jpeg;base64,AAAA', updatedAt: null }
  const html = page([{ ...entry, profile }])
  expect(html).toContain('One &lt;b>two&lt;/b>\n[x](https://bio.test)')
  expect(html).toContain('&lt;i>Baker&lt;/i> · she/her · Ghent')
  expect(html).toContain('https://ann.test/&lt;script>')
  expect(html).toContain('https://xn--bcher-kva.test/me?a=1')
  expect(html).toContain('src="data:image/jpeg;base64,AAAA"')
  expect([...html.matchAll(/<a[^>]*href="([^"]*)"/g)].map((m) => m[1])).toEqual(['/admin/review', '/admin/review?who=registered'])
  for (const picture of ['https://ann.test/a.jpg', 'data:image/svg+xml,<svg/>']) expect(page([{ ...entry, profile: { ...profile, picture } }])).not.toContain('<img')
})

test('an empty profile is named for a member, not for a guest', () => {
  expect(page([entry])).toContain('No profile.')
  expect(page([{ ...entry, isGuest: true }])).not.toContain('No profile.')
})

test('a refusal stands beside the buttons of the person it is about', () => {
  const html = page([entry, { ...entry, id: 'u2', handle: 'other' }], { results: [{ id: 'u2', name: '@other', ok: false, message: 'Look again.' }] })
  const [, first, second] = html.slice(html.indexOf('class="people')).split('class="pick')
  expect(first).not.toContain('Look again.')
  expect(second).toMatch(/Look again\.[^]*\?\/approve/)
})

test('approve sends exactly what was shown; each person succeeds or fails alone', async () => {
  const fetch = vi.fn(async (url: string) => url.includes('u2')
    ? new Response(JSON.stringify({ error: 'This person changed their name or posted again. Look again before approving.' }), { status: 409 })
    : new Response(JSON.stringify({ published: 1, dropped: 2 })))
  const seen = (id: string) => JSON.stringify({ id, handle: id, displayName: id, postIds: ['h1'], profileUpdatedAt: null })
  const res = await actions.approve(event([['person', seen('u1')], ['person', seen('u2')]], fetch) as never)
  expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ handle: 'u1', displayName: 'u1', postIds: ['h1'], profileUpdatedAt: null })
  expect(res).toEqual({ results: [
    { id: 'u1', name: '@u1', ok: true, message: 'approved, 1 post published, 2 replies dropped because what they answer is gone' },
    { id: 'u2', name: '@u2', ok: false, message: 'This person changed their name or posted again. Look again before approving.' }
  ] })
})

test('Enter on a tick box approves, deletes and bans nobody', async () => {
  const { body } = render(Page, { props: { data: { items: [entry], total: 1, nextCursor: null, who: '', cursor: undefined }, form: null } } as never)
  for (const form of [body.slice(body.indexOf('id="bulk"')), formOf(body, 'ban')]) expect(form.match(/<button[^>]*>/)![0]).toMatch(/^(?!.*disabled).*value=""/)
  for (const action of [actions.approve, actions.remove, actions.ban]) {
    const fetch = vi.fn()
    const e = event([], fetch)
    e.request = new Request('http://x/admin/review', { method: 'POST', body: new URLSearchParams([['person', '{"id":"u1"}'], ['verb', '']]) })
    expect(await action(e as never)).toMatchObject({ status: 400 })
    expect(fetch).not.toHaveBeenCalled()
  }
})

test('a waiting post shows the page it answers, as a card or as the bare address', () => {
  const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving day', summary: 'Boxes everywhere.', author: { name: 'Jane Doe', url: 'https://jane.example/' }, authorPhoto: true, picture: true }
  const waiting = { ...entry, posts: [
    { ...entry.posts[0], page: { url: card.url, card: { ...card, title: '<b>Moving</b>' }, authorPhoto: 'data:image/jpeg;base64,AAAA', picture: 'data:image/jpeg;base64,BBBB' } },
    { ...entry.posts[0], id: 'h2', page: { url: 'https://bare.example/?p=1', card: null, authorPhoto: null, picture: null } }
  ] }
  const html = page([waiting])
  expect(html).toContain('&lt;b>Moving&lt;/b>')
  expect(html).toContain('src="data:image/jpeg;base64,AAAA"')
  expect(html).toContain('src="data:image/jpeg;base64,BBBB"')
  expect(html).toContain('>bare.example?p=1</a>')
  expect(html).not.toMatch(/u-in-reply-to|\/page-card\//)
})
