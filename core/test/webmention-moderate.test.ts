import { test, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { authorKey, siteOf } from '../src/webmentions/rules.ts'
import type { ReadResponse } from '../src/webmentions/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = '2026-12-29T00:00:00.000Z'
const later = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString()
const AL = 'https://a.example/al'

interface Item { id: string; postId: string; page: string; site: string; content: string; state: string; decidedByAdmin: boolean; changedAt: string; postText: string; ownerHandle: string }
interface Settings { mode: string; siteOn: boolean; waiting: number; on: boolean; defaultMode: string; rules: { id: number; byAdmin: boolean; action: string; covers: string; site: string; authorUrl: string; createdAt: string }[]; audit: { actorHandle: string | null; action: string; about: string; createdAt: string }[]; failures: unknown[] }

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const wm = t.webmentions
  const person = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, T)
    const post = t.store.createLocalPost({ author: { ...user, kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content: `hi from ${name}`, replyToId: null, now: T, publicUrl: PUB }).id
    return { id: user.id, handle: user.handle, cookie, post }
  }
  const ann = await person('ann')
  const bob = await person('bob')
  const admin = await t.admin()
  // One response; the page is its own source. Returns its id.
  const response = (page: string, over: Partial<ReadResponse> & { postId?: string; at?: string } = {}): string => {
    const { postId = ann.post, at = T, ...read } = over
    wm.apply({ postId, source: page, read: { kind: 'reply', page, site: siteOf(page), authorName: 'Al', authorUrl: AL, content: '<p>one</p>', publishedAt: T, ...read }, now: at })
    return raw.prepare(`SELECT id FROM webmentions WHERE post_id = ? AND page = ?`).pluck().get(postId, page) as string
  }
  const row = (id: string) => raw.prepare(`SELECT state, decided_by_admin AS byAdmin, changed_at AS changedAt FROM webmentions WHERE id = ?`).get(id) as { state: string; byAdmin: number; changedAt: string }
  const states = (...ids: string[]) => ids.map((id) => row(id).state)
  // What the screen would send: the time it saw.
  const act = async (cookie: string, id: string, action: string, changedAt = row(id)?.changedAt ?? T) => {
    const base = cookie === admin ? '/admin' : '/me'
    const res = await t.send('POST', `${base}/webmentions/${id}`, cookie, { action, changedAt })
    return [res.status, ((await res.json()) as { error?: string }).error ?? null] as const
  }
  const get = async <R = Settings>(cookie: string, path: string): Promise<R> => (await (await t.send('GET', path, cookie)).json()) as R
  const list = (cookie: string, query = 'state=waiting') => get<{ items: Item[]; nextCursor: string | null }>(cookie, `${cookie === admin ? '/admin' : '/me'}/webmentions?${query}`)
  const addRule = (cookie: string, action: string, site: string) => t.send('POST', `${cookie === admin ? '/admin' : '/me'}/webmentions/rules`, cookie, { action, site })
  const drop = (cookie: string, id: number) => t.send('DELETE', `${cookie === admin ? '/admin' : '/me'}/webmentions/rules/${id}`, cookie)
  const settings = (cookie: string) => get(cookie, `${cookie === admin ? '/admin' : '/me'}/webmentions/settings`)
  const audit = () => raw.prepare(`SELECT action, about FROM webmention_audit ORDER BY id`).all() as { action: string; about: string }[]
  const hold = (userId: string) => wm.setMode(userId, 'hold')
  return { ...t, raw, wm, ann, bob, admin, response, row, states, act, get, list, addRule, drop, settings, audit, hold }
}

const P = (n: number | string, host = 'a.example') => `https://${host}/${n}`

test('approve shows the response and the sender\'s other waiting ones for this member, and allows them on that site', async () => {
  const s = await setup()
  const one = s.response(P(1)), two = s.response(P(2))
  const other = s.response(P(3), { authorUrl: 'https://a.example/eve' })
  const elsewhere = s.response(P(4, 'b.example'))
  const bobs = s.response(P(5), { postId: s.bob.post })
  expect(await s.act(s.ann.cookie, one, 'approve')).toEqual([200, null])
  expect(s.states(one, two, other, elsewhere, bobs)).toEqual(['shown', 'shown', 'waiting', 'waiting', 'waiting'])
  expect(s.row(one).byAdmin).toBe(0)
  expect((await s.settings(s.ann.cookie)).rules).toMatchObject([{ byAdmin: false, action: 'allow', covers: 'person', site: 'a.example', authorUrl: authorKey(AL) }])
  expect(s.states(s.response(P(6)))).toEqual(['shown'])
  expect(s.audit()).toEqual([])
})

test('approving a page without an author allows only such pages of that site', async () => {
  const s = await setup()
  const one = s.response(P(1), { authorUrl: '' })
  const named = s.response(P(2))
  await s.act(s.ann.cookie, one, 'approve')
  expect(s.states(one, named, s.response(P(3), { authorUrl: '' }), s.response(P(4, 'b.example'), { authorUrl: '' }))).toEqual(['shown', 'waiting', 'shown', 'waiting'])
})

test('an admin approving shows that sender\'s waiting ones for everyone, except members who hold everything', async () => {
  const s = await setup()
  const cat = s.response(P('c'), { postId: s.bob.post })
  const one = s.response(P(1)), two = s.response(P(2), { postId: s.bob.post })
  s.hold(s.bob.id)
  expect(await s.act(s.admin, one, 'approve')).toEqual([200, null])
  expect(s.states(one, two, cat)).toEqual(['shown', 'waiting', 'waiting'])
  expect([s.row(one).byAdmin, s.row(two).byAdmin]).toEqual([1, 0])
  s.wm.setMode(s.bob.id, 'accept')
  await s.act(s.admin, s.response(P(3)), 'approve')
  expect(s.states(two, cat)).toEqual(['shown', 'shown'])
  expect(s.audit()).toEqual([{ action: 'approve', about: `Interaction from ${P(1)}, on a.example, by ${AL}` }, { action: 'approve', about: `Interaction from ${P(3)}, on a.example, by ${AL}` }])
})

test('a member who holds everything approves one and no other follows', async () => {
  const s = await setup()
  const one = s.response(P(1)), two = s.response(P(2))
  s.hold(s.ann.id)
  await s.act(s.ann.cookie, one, 'approve')
  expect(s.states(one, two)).toEqual(['shown', 'waiting'])
})

test('hide and show', async () => {
  const s = await setup()
  const one = s.response(P(1))
  expect(await s.act(s.ann.cookie, one, 'hide')).toEqual([200, null])
  expect(s.states(one)).toEqual(['hidden'])
  expect((await s.list(s.ann.cookie, 'state=hidden')).items.map((i) => i.id)).toEqual([one])
  expect(await s.act(s.ann.cookie, one, 'show')).toEqual([200, null])
  expect(s.states(one)).toEqual(['shown'])
})

test('a hidden response whose page is gone is in no list and cannot be shown; one without text can', async () => {
  const s = await setup()
  const gone = s.response(P(1))
  const bare = s.response(P(2), { kind: 'mention', content: '' })
  await s.act(s.ann.cookie, gone, 'hide')
  await s.act(s.ann.cookie, bare, 'hide')
  s.wm.removed({ postId: s.ann.post, source: P(1) })
  for (const cookie of [s.ann.cookie, s.admin]) {
    expect((await s.list(cookie, 'state=hidden')).items.map((i) => i.id)).toEqual([bare])
    expect(await s.act(cookie, gone, 'show')).toEqual([404, 'unknown'])
  }
  expect(await s.act(s.ann.cookie, bare, 'show')).toEqual([200, null])
  // The page comes back with no text either: listed again, still hidden.
  const again = s.response(P(3), { kind: 'like', content: '' })
  await s.act(s.ann.cookie, again, 'hide')
  s.wm.removed({ postId: s.ann.post, source: P(3) })
  s.response(P(3), { kind: 'like', content: '' })
  expect((await s.list(s.ann.cookie, 'state=hidden')).items.map((i) => i.id)).toEqual([again])
})

test.each([['block-person', 'person', '', authorKey(AL)], ['block-site', 'site', 'a.example', '']])(
  '%s hides what is shown or waiting of the member\'s own, admin-shown too; lifting changes nothing', async (action, covers, site, authorUrl) => {
    const s = await setup()
    const shown = s.response(P(1)), waiting = s.response(P(2))
    const bobs = s.response(P(3), { postId: s.bob.post })
    await s.act(s.admin, shown, 'show')
    expect(await s.act(s.ann.cookie, waiting, action)).toEqual([200, null])
    expect(s.states(shown, waiting, bobs)).toEqual(['hidden', 'hidden', 'waiting'])
    const rules = (await s.settings(s.ann.cookie)).rules
    expect(rules).toMatchObject([{ action: 'block', covers, site, authorUrl }])
    expect((await s.drop(s.ann.cookie, rules[0].id)).status).toBe(200)
    expect(s.states(shown, waiting)).toEqual(['hidden', 'hidden'])
    // What the block hid is the member's to show again.
    expect(await s.act(s.ann.cookie, shown, 'show')).toEqual([200, null])
  })

test('a site block reaches the hosts under it, a person block the person on every site', async () => {
  const s = await setup()
  const one = s.response(P(1)), sub = s.response(P(2, 'sub.a.example'), { authorUrl: '' }), elsewhere = s.response(P(3, 'b.example'))
  await s.act(s.ann.cookie, one, 'block-site')
  expect(s.states(one, sub, elsewhere)).toEqual(['hidden', 'hidden', 'waiting'])
  const two = s.response(P(4, 'c.example'))
  await s.act(s.ann.cookie, elsewhere, 'block-person')
  expect(s.states(two)).toEqual(['hidden'])
})

test('blocking a person without an address is refused', async () => {
  const s = await setup()
  const one = s.response(P(1), { authorUrl: '' })
  expect(await s.act(s.admin, one, 'block-person')).toEqual([409, 'no-author'])
  expect([s.states(one), s.audit()]).toEqual([['waiting'], []])
})

test.each(['block-person', 'block-site'])('%s ends what was allowed, so lifting it does not let the sender back in', async (action) => {
  const s = await setup()
  const one = s.response(P(1))
  await s.act(s.ann.cookie, one, 'approve')
  await s.addRule(s.ann.cookie, 'allow', 'other.example')
  await s.addRule(s.admin, 'allow', 'a.example')
  await s.act(s.ann.cookie, one, action)
  const rules = (await s.settings(s.ann.cookie)).rules
  expect(rules.map((r) => [r.action, r.site]).sort()).toEqual([['allow', 'other.example'], ['block', action === 'block-site' ? 'a.example' : '']].sort())
  await s.drop(s.ann.cookie, rules.find((r) => r.action === 'block')!.id)
  s.raw.prepare(`DELETE FROM webmention_rules WHERE owner_id IS NULL`).run()
  expect(s.states(s.response(P(2)))).toEqual(['waiting'])
})

test('a member cannot reverse an admin\'s hide or show, but can still block', async () => {
  const s = await setup()
  const hidden = s.response(P(1)), shown = s.response(P(2))
  await s.act(s.admin, hidden, 'hide')
  await s.act(s.admin, shown, 'show')
  for (const id of [hidden, shown]) {
    for (const action of ['hide', 'show', 'approve']) expect(await s.act(s.ann.cookie, id, action)).toEqual([409, 'admin'])
  }
  expect(s.states(hidden, shown)).toEqual(['hidden', 'shown'])
  expect((await s.list(s.ann.cookie, 'state=shown')).items[0].decidedByAdmin).toBe(true)
  expect(await s.act(s.ann.cookie, shown, 'block-site')).toEqual([200, null])
  expect(s.states(hidden, shown)).toEqual(['hidden', 'hidden'])
})

test.each(['block-person', 'block-site'])('while the member\'s %s stands, neither the member nor the admin can show or approve', async (action) => {
  const s = await setup()
  const one = s.response(P(1))
  await s.act(s.ann.cookie, one, action)
  const rules = (await s.settings(s.ann.cookie)).rules
  for (const verb of ['show', 'approve']) {
    expect(await s.act(s.ann.cookie, one, verb)).toEqual([409, 'blocked-by-you'])
    expect(await s.act(s.admin, one, verb)).toEqual([409, 'blocked-by-member'])
  }
  expect([s.states(one), (await s.settings(s.ann.cookie)).rules, s.audit()]).toEqual([['hidden'], rules, []])
  expect(await s.act(s.ann.cookie, one, 'hide')).toEqual([200, null]) // hiding shows nothing
  await s.drop(s.ann.cookie, rules[0].id)
  expect(await s.act(s.ann.cookie, one, 'approve')).toEqual([200, null])
  expect(s.states(one)).toEqual(['shown'])
})

test('while an admin\'s block stands, neither can show; lifted, the member can, and what they had hidden was never touched', async () => {
  const s = await setup()
  const mine = s.response(P(1)), waiting = s.response(P(2)), shown = s.response(P(3))
  await s.act(s.ann.cookie, mine, 'hide')
  await s.act(s.admin, shown, 'show')
  const before = s.row(mine)
  await s.addRule(s.admin, 'block', 'a.example')
  expect(s.states(mine, waiting, shown)).toEqual(['hidden', 'hidden', 'hidden'])
  expect(s.row(mine)).toEqual(before)
  expect([s.row(waiting).byAdmin, s.row(shown).byAdmin]).toEqual([0, 0])
  for (const id of [mine, waiting, shown]) {
    expect(await s.act(s.ann.cookie, id, 'show')).toEqual([409, 'blocked-by-admin'])
    expect(await s.act(s.admin, id, 'approve')).toEqual([409, 'blocked-by-you'])
  }
  await s.drop(s.admin, (await s.settings(s.admin)).rules[0].id)
  for (const id of [mine, waiting, shown]) expect(await s.act(s.ann.cookie, id, 'show')).toEqual([200, null])
})

test('a refusal names a stale screen first, then the admin\'s decision, then the block', async () => {
  const s = await setup()
  const one = s.response(P(1))
  await s.act(s.admin, one, 'hide')
  await s.addRule(s.ann.cookie, 'block', 'a.example')
  await s.addRule(s.admin, 'block', 'a.example')
  expect(await s.act(s.ann.cookie, one, 'show', T)).toEqual([409, 'changed'])
  expect(await s.act(s.ann.cookie, one, 'show')).toEqual([409, 'admin'])
  const two = s.row(one).changedAt
  s.raw.prepare(`UPDATE webmentions SET decided_by_admin = 0`).run()
  expect(await s.act(s.ann.cookie, one, 'show', two)).toEqual([409, 'blocked-by-you'])
})

test('an admin\'s allow publishes only for members who accept; a member\'s own approve still shows the others', async () => {
  const s = await setup()
  const one = s.response(P(1)), two = s.response(P(2)), bobs = s.response(P(3), { postId: s.bob.post })
  s.wm.setMode(s.ann.id, 'off')
  await s.addRule(s.admin, 'allow', 'a.example')
  expect(s.states(one, two, bobs)).toEqual(['waiting', 'waiting', 'shown'])
  await s.act(s.ann.cookie, one, 'approve')
  expect(s.states(one, two)).toEqual(['shown', 'shown'])
})

test('the audit names the author address and the site, also of a removed rule and a page without an author', async () => {
  const s = await setup()
  const named = s.response(P(1)), bare = s.response(P(2, 'b.example'), { authorUrl: '' })
  await s.act(s.admin, named, 'block-person')
  await s.act(s.admin, bare, 'approve')
  for (const rule of (await s.settings(s.admin)).rules) await s.drop(s.admin, rule.id)
  expect(s.audit().map((a) => a.about)).toEqual([
    `Interaction from ${P(1)}, on a.example, by ${AL}`,
    `Interaction from ${P(2, 'b.example')}, on b.example, by no author address`,
    `Removed the block rule for the author ${authorKey(AL)}`,
    'Removed the allow rule for pages without an author on b.example',
  ])
})

test('an action on a response that changed since is refused', async () => {
  const s = await setup()
  const one = s.response(P(1))
  const seen = s.row(one).changedAt
  s.response(P(1), { content: '<p>two</p>', at: later(1) })
  for (const cookie of [s.ann.cookie, s.admin]) expect(await s.act(cookie, one, 'approve', seen)).toEqual([409, 'changed'])
  expect([s.states(one), s.audit()]).toEqual([['waiting'], []])
  expect(await s.act(s.ann.cookie, one, 'approve')).toEqual([200, null])
  // So is a second action from the same screen.
  expect(await s.act(s.ann.cookie, one, 'hide', later(1))).toEqual([409, 'changed'])
})

test('another member\'s response cannot be read or acted on, whatever the action', async () => {
  const s = await setup()
  const one = s.response(P(1))
  for (const action of ['approve', 'hide', 'show', 'block-person', 'block-site']) expect(await s.act(s.bob.cookie, one, action)).toEqual([404, 'unknown'])
  expect((await s.list(s.bob.cookie)).items).toEqual([])
  expect([s.states(one), (await s.settings(s.bob.cookie)).rules]).toEqual([['waiting'], []])
  // Nor another's rules, nor the admin's.
  await s.addRule(s.ann.cookie, 'block', 'z.example')
  await s.addRule(s.admin, 'block', 'y.example')
  const ids = (await s.settings(s.admin)).rules.concat((await s.settings(s.ann.cookie)).rules).map((r) => r.id)
  for (const id of ids) expect((await s.drop(s.bob.cookie, id)).status).toBe(404)
  expect(s.raw.prepare(`SELECT count(*) FROM webmention_rules`).pluck().get()).toBe(2)
  expect((await s.drop(s.admin, ids.at(-1)!)).status).toBe(404) // a member's rule is not the admin's
  expect((await s.drop(s.ann.cookie, ids[0])).status).toBe(404)
})

test('who may call what', async () => {
  const s = await setup()
  const one = s.response(P(1))
  const guest = await s.guest()
  const routes: [string, string][] = [
    ['GET', '/webmentions'], ['GET', '/webmentions/settings'], ['PUT', '/webmentions/settings'],
    ['POST', `/webmentions/${one}`], ['POST', '/webmentions/rules'], ['DELETE', '/webmentions/rules/1'],
  ]
  for (const [method, path] of routes) {
    const body = method === 'GET' || method === 'DELETE' ? undefined : {}
    expect([path, (await s.send(method, `/me${path}`, '', body)).status]).toEqual([path, 401])
    expect([path, (await s.send(method, `/me${path}`, guest, body)).status]).toEqual([path, 403])
    expect([path, (await s.send(method, `/admin${path}`, '', body)).status]).toEqual([path, 401])
    expect([path, (await s.send(method, `/admin${path}`, s.ann.cookie, body)).status]).toEqual([path, 403])
  }
  expect([s.states(one), s.audit()]).toEqual([['waiting'], []])
})

test('lists are newest first and page without gaps or repeats', async () => {
  const s = await setup()
  const ids = [s.response(P(1), { at: later(1) }), s.response(P(2), { at: later(3) }), s.response(P(3), { at: later(3) }), s.response(P(4), { at: later(2) })]
  const seen: Item[] = []
  let cursor: string | null = null
  do {
    const page: { items: Item[]; nextCursor: string | null } = await s.list(s.ann.cookie, `state=waiting&limit=1${cursor ? `&cursor=${cursor}` : ''}`)
    seen.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  expect(seen.map((i) => i.changedAt)).toEqual([later(3), later(3), later(2), later(1)])
  expect(seen.map((i) => i.id).sort()).toEqual([...ids].sort())
  expect(seen.at(-1)).toEqual({
    id: ids[0], postId: s.ann.post, page: P(1), site: 'a.example', kind: 'reply', authorName: 'Al', authorUrl: AL,
    content: '<p>one</p>', publishedAt: T, changedAt: later(1), state: 'waiting', decidedByAdmin: false, postText: 'hi from ann', ownerHandle: s.ann.handle, picture: null, network: null, start: null,
  })
  for (const bad of ['state=gone', 'cursor=x', 'limit=x', `q=${'a'.repeat(257)}`]) {
    expect((await s.send('GET', `/me/webmentions?${bad}`, s.ann.cookie)).status).toBe(400)
  }
})

test('the admin searches by the owner\'s handle and the site; % and _ are literal', async () => {
  const s = await setup()
  s.response(P(1)); s.response(P(2, 'b.example'), { postId: s.bob.post }); s.response(P(3, 'c_d.example'))
  const found = async (q: string) => (await s.list(s.admin, `state=waiting&q=${encodeURIComponent(q)}`)).items.map((i) => i.site).sort()
  expect(await found(s.bob.handle)).toEqual(['b.example'])
  expect(await found('A.EXAM')).toEqual(['a.example'])
  expect(await found('_')).toEqual(['c_d.example'])
  expect(await found('%')).toEqual([])
  expect(await found('\\')).toEqual([])
})

test('a typed site is stored as its host; a bad one is refused', async () => {
  const s = await setup()
  for (const typed of ['Example.COM.', 'https://example.com/x', ' example.com ']) expect((await s.addRule(s.ann.cookie, 'block', typed)).status).toBe(200)
  expect((await s.settings(s.ann.cookie)).rules).toMatchObject([{ action: 'block', covers: 'site', site: 'example.com', authorUrl: '' }])
  for (const [action, site] of [['block', ''], ['block', 'nodot'], ['block', 'two words.test'], ['mute', 'a.example'], ['block', 7 as unknown as string],
    ['block', '192.0.2.10'], ['block', '0xc0.0.2.10'], ['block', 'http://3221225994/'], ['block', '[2001:db8::1]'], ['allow', '192.0.2.10.'], ['block', `${'a.'.repeat(127)}example`]]) {
    expect((await s.addRule(s.ann.cookie, action, site)).status).toBe(400)
  }
})

test('a site rule: allow shows what waits, a block hides, and a new rule replaces the old', async () => {
  const s = await setup()
  const one = s.response(P(1)), bobs = s.response(P(2), { postId: s.bob.post })
  await s.addRule(s.ann.cookie, 'allow', 'a.example')
  expect(s.states(one, bobs)).toEqual(['shown', 'waiting'])
  await s.addRule(s.ann.cookie, 'block', 'a.example')
  expect(s.states(one, bobs)).toEqual(['hidden', 'waiting'])
  await s.addRule(s.ann.cookie, 'allow', 'a.example')
  expect((await s.settings(s.ann.cookie)).rules).toMatchObject([{ action: 'allow' }])
  expect(s.states(one)).toEqual(['hidden'])
  await s.addRule(s.admin, 'allow', 'a.example')
  expect(s.states(bobs)).toEqual(['shown'])
})

test.each([['jane.example', 'www.jane.example'], ['www.jane.example', 'jane.example']])('%s and %s are one site: approved on one, shown from the other; blocked on one, blocked on both', async (one, other) => {
  const s = await setup()
  await s.act(s.ann.cookie, s.response(P(1, one)), 'approve')
  const next = s.response(P(2, other))
  expect(s.states(next)).toEqual(['shown'])
  await s.act(s.ann.cookie, next, 'block-site')
  expect(s.states(next)).toEqual(['hidden'])
  expect(s.raw.prepare(`SELECT state, count(*) AS n FROM webmentions GROUP BY state`).all()).toEqual([{ state: 'hidden', n: 2 }])
  expect((await s.settings(s.ann.cookie)).rules).toMatchObject([{ action: 'block', site: 'jane.example' }])
  s.response(P(3, one)); s.response(P(4, other))
  expect(s.raw.prepare(`SELECT count(*) FROM webmentions`).pluck().get()).toBe(2)
  expect([one, other].map((h) => s.wm.blocksTarget(s.ann.id, P(5, h)))).toEqual([true, true])

  // Typed, for another member.
  const bobs = s.response(P(1, other), { postId: s.bob.post })
  await s.addRule(s.bob.cookie, 'allow', one)
  expect((await s.settings(s.bob.cookie)).rules).toMatchObject([{ action: 'allow', site: 'jane.example' }])
  expect(s.states(bobs)).toEqual(['shown'])
})

test('settings of a member: their own choice, the rules and how many wait', async () => {
  const s = await setup()
  s.response(P(1)); s.response(P(2), { postId: s.bob.post })
  expect(await s.settings(s.ann.cookie)).toEqual({ mode: 'accept', siteOn: true, rules: [], waiting: 1 })
  expect((await s.send('PUT', '/me/webmentions/settings', s.ann.cookie, { mode: 'hold' })).status).toBe(200)
  expect((await s.send('PUT', '/me/webmentions/settings', s.ann.cookie, { mode: 'sometimes' })).status).toBe(400)
  await s.send('PUT', '/admin/webmentions/settings', s.admin, { on: false })
  // The choice is still there for when the site is on again.
  expect(await s.settings(s.ann.cookie)).toMatchObject({ mode: 'hold', siteOn: false })
  expect(s.audit()).toHaveLength(1)
})

test('settings of the admin: the switch, the default, decisions and sending failures', async () => {
  const s = await setup()
  expect(await s.settings(s.admin)).toEqual({ on: true, defaultMode: 'accept', rules: [], audit: [], failures: [] })
  for (const body of [{}, { on: 'no' }, { defaultMode: 'x' }, { on: false, defaultMode: 'x' }]) {
    expect((await s.send('PUT', '/admin/webmentions/settings', s.admin, body)).status).toBe(400)
  }
  expect(s.audit()).toEqual([])
  expect((await s.send('PUT', '/admin/webmentions/settings', s.admin, { on: false, defaultMode: 'hold' })).status).toBe(200)
  s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, state, next_attempt_at, error) VALUES ('send', ?, 'https://z.example/p', 'failed', ?, 'HTTP 400')`).run(s.ann.post, T)
  s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, state, next_attempt_at) VALUES ('send', ?, 'https://z.example/ok', 'done', ?)`).run(s.ann.post, T)
  const got = await s.settings(s.admin)
  expect(got).toMatchObject({ on: false, defaultMode: 'hold', failures: [{ postId: s.ann.post, target: 'https://z.example/p', error: 'HTTP 400' }] })
  expect(got.audit).toEqual([{ actorHandle: (await s.me(s.admin)).user.handle, action: 'settings', about: 'Webmentions off for the site. Members who have not chosen: hold.', createdAt: expect.any(String) }])
})

test('every admin action writes one audit row, a member\'s none', async () => {
  const s = await setup()
  const ids = [1, 2, 3, 4, 5].map((n) => s.response(P(n, `h${n}.example`), { authorUrl: `https://h${n}.example/al` }))
  const actions = ['approve', 'hide', 'show', 'block-person', 'block-site']
  for (const [i, action] of actions.entries()) expect(await s.act(s.admin, ids[i], action)).toEqual([200, null])
  await s.addRule(s.admin, 'allow', 'z.example')
  const rule = (await s.settings(s.admin)).rules.find((r) => r.site === 'z.example')!
  expect(rule.byAdmin).toBe(true)
  await s.drop(s.admin, rule.id)
  await s.drop(s.admin, rule.id) // nothing left: no row
  expect(s.audit().map((a) => a.action)).toEqual([...actions, 'allow-site', 'remove-rule'])
  expect(s.audit().at(-1)!.about).toBe('Removed the allow rule for the site z.example')
  const before = s.audit().length
  const mine = s.response(P(9))
  await s.act(s.ann.cookie, mine, 'hide')
  await s.addRule(s.ann.cookie, 'block', 'q.example')
  await s.send('PUT', '/me/webmentions/settings', s.ann.cookie, { mode: 'off' })
  await s.drop(s.ann.cookie, (await s.settings(s.ann.cookie)).rules.find((r) => !r.byAdmin)!.id)
  expect(s.audit()).toHaveLength(before)
})

test('GET /me counts the caller\'s waiting responses only', async () => {
  const s = await setup()
  s.response(P(1)); s.response(P(2)); s.response(P(3), { postId: s.bob.post })
  const waiting = async (cookie: string) => (await s.get<{ waitingResponses: number }>(cookie, '/me')).waitingResponses
  expect([await waiting(s.ann.cookie), await waiting(s.bob.cookie)]).toEqual([2, 1])
})

test('feed governance and bans change no response, and a webmention block changes no source', async () => {
  const s = await setup()
  const one = s.response(P(1))
  const id = randomUUID()
  s.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, admin_retained, overridden, created_at) VALUES (?, 'https://a.example/feed.xml', 'single_publisher', 'enabled', 'allowed', 'user_subscription', 0, 0, ?)`,
  ).run(id, T)
  const feeds = () => [s.raw.prepare(`SELECT * FROM remote_sources_v2`).all(), s.raw.prepare(`SELECT * FROM bans`).all()]
  const before = s.row(one)
  expect((await s.send('POST', `/admin/sources/${id}/block`, s.admin, { commandId: randomUUID(), category: 'operator_policy' })).status).toBe(200)
  expect((await s.send('POST', '/admin/bans', s.admin, { kind: 'domain', value: 'a.example' })).status).toBe(200)
  expect(s.row(one)).toEqual(before)
  expect(s.states(s.response(P(2)))).toEqual(['waiting'])
  const governed = feeds()
  await s.act(s.admin, one, 'block-site')
  await s.addRule(s.ann.cookie, 'block', 'a.example')
  expect(feeds()).toEqual(governed)
})

test.each(['hold', 'off'])('from %s back to accept: what waits from an allowed sender is shown, the rest still waits', async (mode) => {
  const s = await setup()
  await s.addRule(s.ann.cookie, 'allow', 'a.example')
  await s.addRule(s.admin, 'allow', 'b.example')
  s.hold(s.ann.id)
  s.hold(s.bob.id)
  const mine = s.response(P(1)), byAdmin = s.response(P(2, 'b.example')), unknown = s.response(P(3, 'c.example'))
  const hidden = s.response(P(4)), bobs = s.response(P(5, 'b.example'), { postId: s.bob.post })
  await s.act(s.ann.cookie, hidden, 'hide')
  s.wm.setMode(s.ann.id, mode as 'hold')
  expect(s.states(mine, byAdmin, unknown, hidden, bobs)).toEqual(['waiting', 'waiting', 'waiting', 'hidden', 'waiting'])
  const save = (m: string) => s.send('PUT', '/me/webmentions/settings', s.ann.cookie, { mode: m })
  // While the site is off nothing new is shown.
  s.wm.setSiteSettings(s.admin, { on: false, now: T })
  await save('accept')
  expect(s.states(mine)).toEqual(['waiting'])
  s.wm.setSiteSettings(s.admin, { on: true, now: T })
  await save('accept')
  expect(s.states(mine, byAdmin, unknown, hidden, bobs)).toEqual(['shown', 'shown', 'waiting', 'hidden', 'waiting'])
  expect(s.row(mine).changedAt).not.toBe(T) // a screen that shows it waiting is stale

  // The default for all members acts for nobody.
  s.raw.prepare(`DELETE FROM webmention_modes`).run()
  await s.send('PUT', '/admin/webmentions/settings', s.admin, { defaultMode: 'accept' })
  expect(s.states(bobs)).toEqual(['waiting'])
})

test('at most 1,000 rules each, the admin too; one that is there can still be changed', async () => {
  const s = await setup()
  const fill = (owner: string | null) => {
    const add = s.raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (?, 'allow', 'site', ?, '', ?)`)
    s.raw.transaction(() => { for (let i = 0; i < 1000; i++) add.run(owner, `s${i}.example`, T) })()
  }
  fill(s.ann.id)
  fill(null)
  const one = s.response(P(1))
  for (const cookie of [s.ann.cookie, s.admin]) {
    const res = await s.addRule(cookie, 'block', 'new.example')
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'there are 1,000 rules already, the most there can be; remove some first'])
    const before = [s.row(one), s.audit().length]
    for (const action of ['approve', 'block-person', 'block-site']) expect(await s.act(cookie, one, action)).toEqual([409, 'there are 1,000 rules already, the most there can be; remove some first'])
    expect([s.row(one), s.audit().length]).toEqual(before)
    expect((await s.addRule(cookie, 'block', 's1.example')).status).toBe(200)
  }
  expect((await s.addRule(s.bob.cookie, 'block', 'new.example')).status).toBe(200)
  expect(await s.act(s.ann.cookie, one, 'hide')).toEqual([200, null]) // needs no rule
})

test('a member\'s changes are limited by the hour, an admin\'s are not; reading is free', async () => {
  const s = await setup()
  const rule = async (cookie: string, i: number) => (await s.addRule(cookie, i % 2 ? 'allow' : 'block', 'z.example')).status
  expect((await s.addRule(s.ann.cookie, 'block', 'nodot')).status).toBe(400) // refused: not counted
  for (let i = 0; i < 300; i++) expect(await rule(s.ann.cookie, i)).toBe(200)
  expect(await rule(s.ann.cookie, 0)).toBe(429)
  expect((await s.act(s.ann.cookie, s.response(P(1)), 'hide'))[0]).toBe(429)
  expect((await s.drop(s.ann.cookie, 1)).status).toBe(429)
  expect((await s.send('GET', '/me/webmentions', s.ann.cookie)).status).toBe(200)
  expect(await rule(s.bob.cookie, 0)).toBe(200)
  for (let i = 0; i < 301; i++) expect(await rule(s.admin, i)).toBe(200)
})
