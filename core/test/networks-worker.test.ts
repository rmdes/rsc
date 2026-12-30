import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AnswerReader, NetworkAnswer, Person, Thread } from '../src/networks/answers.ts'
import { createOut } from '../src/networks/out.ts'
import { NetworkStore } from '../src/networks/store.ts'
import type { Network, NetworkClient, Outcome, Outgoing, Sent, Session } from '../src/networks/types.ts'
import { createNetworkWorker } from '../src/networks/worker.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { smallPicture } from './picture-helper.ts'

const MIN = 60_000, HOUR = 60 * MIN
const START = Date.parse('2026-12-30T10:00:00.000Z')
const OK: Outcome<Sent> = { ok: { remoteId: '7', url: 'https://m.example/@ann/7' } }
const LATER = { later: 'busy' }, UNCLEAR = { unclear: 'no answer' }, NO = { refused: 'no' }

let log: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  log = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

// A call that waits until told how it ends.
function held<T>() {
  let release!: (v: T) => void
  const answer = new Promise<T>((r) => { release = r })
  return { answer: () => answer, release }
}

function fakeClient() {
  return {
    send: vi.fn(async (_s: Session, _post: Outgoing) => OK),
    edit: vi.fn(async (_s: Session, sent: Sent, _post: Outgoing): Promise<Outcome<Sent>> => ({ ok: sent })),
    remove: vi.fn(async (_s: Session, _sent: Sent): Promise<Outcome<null>> => ({ ok: null })),
    signOut: vi.fn(async () => {}),
  } satisfies NetworkClient
}

const nothing: Thread = { likes: 0, shares: 0, answers: [], notTaken: [] }
function fakeReader() {
  return {
    thread: vi.fn(async (): Promise<Thread | null> => nothing),
    one: vi.fn(async (_copy: unknown, _id: string): Promise<NetworkAnswer | 'gone' | 'not taken' | null> => null),
    people: vi.fn(async (_copy: unknown, _kind: string): Promise<Person[] | null> => []),
  } satisfies AnswerReader
}

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const net = new NetworkStore(raw)
  const time = { at: START }
  const iso = () => new Date(time.at).toISOString()
  const { user } = await t.me(await t.register('ann@x.test'))
  t.repo.people.stampApproved(user.id, iso())
  const ann = (await t.repo.getUser(user.id))!
  const real = createOut({
    raw, publicUrl: PUB, itemOf: (id) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null })), copiesOf: (ids) => net.of(ids),
    readLink: async () => null, loadPhoto: async () => null, cards: { get: async () => 'busy' }, siteName: async () => 'RSC',
  })
  const out = { ...real, build: vi.fn(real.build) }
  const mastodon = { ...fakeClient(), mayRepeat: vi.fn(() => true) }, bluesky = fakeClient()
  const answers = { mastodon: fakeReader(), bluesky: fakeReader() }
  const w = createNetworkWorker({ store: net, out, clients: { mastodon, bluesky }, answers, now: () => time.at })

  const unlock = randomBytes(32).toString('base64url')
  const connect = (network: Network, key = unlock, over = {}) =>
    net.put(key, { memberId: ann.id, network, accountId: 'acc-1', address: '@ann@m.example', server: 'https://m.example', limit: 500, ...over }, { token: 'SECRET' })
  connect('mastodon'); connect('bluesky')
  const session = (network: Network, key = unlock) => net.openSession(ann.id, network, key)!
  const both = () => [session('mastodon'), session('bluesky')]

  const publish = (content = 'one') => t.store.createLocalPost({ author: ann, content, replyToId: null, now: iso(), publicUrl: PUB }).id
  const edit = (postId: string, content: string, pictures?: { id: string; alt: string }[]) => void t.store.editLocalPost({ postId, authorId: ann.id, content, now: iso(), pictures })
  const remove = (postId: string) => t.store.deleteLocalPost({ postId, actor: { kind: 'author' }, now: iso() })
  const after = async (ms: number) => { time.at += ms; await vi.advanceTimersByTimeAsync(ms) }
  const settled = () => after(0)
  const send = (postId: string, sessions = [session('mastodon')], form: string = randomUUID()) => { w.sendCopies(postId, form, sessions); return settled() }
  const state = (postId: string) => Object.fromEntries(net.copiesOf(postId).map((c) => [c.network, c.state]))
  const row = (postId: string) => net.copiesOf(postId)[0]
  const texts = (f: { mock: { calls: unknown[][] } }, at = 1) => f.mock.calls.map((c) => (c[at] as Outgoing).html.replace(/<[^>]*>|\s/g, ''))
  return { ...t, raw, net, time, iso, ann, out, mastodon, bluesky, answers, w, unlock, connect, session, both, publish, edit, remove, after, settled, send, state, row, texts }
}

// ---- sending -------------------------------------------------------------------

test('a post goes to every network that was chosen, once for each form and post', async () => {
  const s = await setup()
  const id = s.publish()
  s.w.sendCopies(id, 'f', s.both())
  await s.settled()
  await s.send(id, s.both(), 'f')
  await s.send(id, s.both(), 'g')
  expect([s.mastodon.send.mock.calls.length, s.bluesky.send.mock.calls.length]).toEqual([1, 1])
  expect(s.mastodon.send.mock.calls[0][1]).toMatchObject({ key: id, url: `${PUB}/post/${id}` })
  expect(s.net.copiesOf(id)).toMatchObject([{ network: 'mastodon', state: 'sent', remoteId: '7', sentAt: s.iso() }, { network: 'bluesky', state: 'sent' }])
  expect(vi.getTimerCount()).toBe(0)
})

test('whatever breaks, the one who publishes hears nothing, and no key gets into the log', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockRejectedValueOnce(new Error('request with SECRET'))
  await s.send(id)
  expect(s.state(id)).toEqual({ mastodon: 'unclear' })
  s.out.build.mockRejectedValueOnce(new Error('SECRET'))
  const other = s.publish()
  await s.send(other)
  expect(s.state(other)).toEqual({ mastodon: 'waiting' }) // surely not sent
  const third = s.publish()
  const sessions = s.both()
  s.repo.close()
  expect(() => s.w.sendCopies(third, 'f', sessions)).not.toThrow()
  await s.after(HOUR)
  expect(log).toHaveBeenCalled()
  expect(JSON.stringify(log.mock.calls.map((c: unknown[]) => c.map(String)))).not.toContain('SECRET')
})

test('again after 1, 5 and 15 minutes, then no more', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValue(LATER as never)
  await s.send(id)
  const counts: number[] = []
  for (const ms of [MIN - 1, 1, 5 * MIN - 1, 1, 15 * MIN - 1]) { await s.after(ms); counts.push(s.mastodon.send.mock.calls.length) }
  expect(counts).toEqual([1, 2, 2, 3, 3])
  expect(s.row(id)).toMatchObject({ state: 'waiting', why: 'busy' })
  await s.after(1)
  expect(s.mastodon.send).toHaveBeenCalledTimes(4)
  expect(s.row(id)).toMatchObject({ state: 'refused', why: 'busy' })
  await s.after(HOUR)
  expect([s.mastodon.send.mock.calls.length, vi.getTimerCount()]).toEqual([4, 0])
})

test('a refusal is the end', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValue(NO as never)
  await s.send(id)
  expect(s.row(id)).toMatchObject({ state: 'refused', why: 'no' })
  expect(vi.getTimerCount()).toBe(0)
})

test('an unclear end is repeated where the server remembers, and stays unclear until it is clear', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never).mockResolvedValueOnce(LATER as never)
  await s.send(id)
  expect(s.state(id)).toEqual({ mastodon: 'unclear' })
  await s.after(MIN)
  expect(s.state(id)).toEqual({ mastodon: 'unclear' }) // the first one may be there
  await s.after(5 * MIN)
  expect(s.state(id)).toEqual({ mastodon: 'sent' })
  expect(new Set(s.mastodon.send.mock.calls.map(([, p]) => p.key))).toEqual(new Set([id]))
  const refused = s.publish()
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never).mockResolvedValueOnce(NO as never)
  await s.send(refused)
  await s.after(MIN)
  expect(s.row(refused)).toMatchObject({ state: 'unclear', why: 'no' })
})

test('elsewhere on Mastodon an unclear end is the end; Bluesky is asked again', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.mayRepeat.mockReturnValue(false)
  s.mastodon.send.mockResolvedValueOnce(LATER as never).mockResolvedValueOnce(UNCLEAR as never)
  s.bluesky.send.mockResolvedValueOnce(UNCLEAR as never)
  await s.send(id, s.both())
  await s.after(MIN)
  expect(s.state(id)).toEqual({ mastodon: 'unclear', bluesky: 'sent' })
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(2)
})

test('an unclear end is not repeated after the hour, whatever held it up', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never)
  await s.send(id)
  s.time.at += HOUR
  await s.after(MIN)
  expect(s.mastodon.send).toHaveBeenCalledTimes(1)
  expect(s.state(id)).toEqual({ mastodon: 'unclear' })
  expect(vi.getTimerCount()).toBe(0)
})

test('a few at once for the whole site, and the next one when a place is free', async () => {
  const s = await setup()
  const calls = Array.from({ length: 6 }, () => held<typeof OK>())
  for (const c of calls) s.mastodon.send.mockImplementationOnce(c.answer)
  const ids = calls.map(() => s.publish())
  for (const id of ids) s.w.sendCopies(id, id, [s.session('mastodon')])
  await s.settled()
  expect(s.mastodon.send).toHaveBeenCalledTimes(4)
  expect(s.state(ids[5])).toEqual({ mastodon: 'waiting' })
  calls[0].release(OK)
  await s.settled()
  expect(s.mastodon.send).toHaveBeenCalledTimes(5)
  for (const c of calls) c.release(OK)
  await s.settled()
  expect(ids.map((id) => s.state(id).mastodon)).toEqual(ids.map(() => 'sent'))
})

// ---- the post changes meanwhile ------------------------------------------------

test('the next attempt takes the post as it is then; changed while it is prepared too', async () => {
  const s = await setup()
  const id = s.publish('one')
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(id)
  s.edit(id, 'two')
  s.w.editCopies(id, [s.session('mastodon')])
  const build = s.out.build.getMockImplementation()!
  s.out.build.mockImplementationOnce(async (...a) => { const made = await build(...a); s.edit(id, 'three'); return made })
  await s.after(MIN)
  expect(s.texts(s.mastodon.send)).toEqual(['one', 'three'])
  expect(s.mastodon.edit).not.toHaveBeenCalled()
})

test('changed while its copy was on the way: one edit after it', async () => {
  const s = await setup()
  const id = s.publish('one')
  const calls = [held<typeof OK>(), held<typeof OK>()]
  s.mastodon.send.mockImplementationOnce(calls[0].answer)
  s.bluesky.send.mockImplementationOnce(calls[1].answer)
  await s.send(id, s.both())
  s.edit(id, 'two')
  s.w.editCopies(id, s.both())
  s.edit(id, 'three')
  s.w.editCopies(id, s.both())
  await s.settled()
  expect(s.mastodon.edit).not.toHaveBeenCalled()
  for (const c of calls) c.release(OK)
  await s.settled()
  expect([s.texts(s.mastodon.edit, 2), s.texts(s.bluesky.edit, 2)]).toEqual([['three'], ['three']])
  expect(s.mastodon.edit.mock.calls[0][1]).toEqual({ remoteId: '7', url: 'https://m.example/@ann/7' })
  expect(s.net.copiesOf(id).map((c) => c.edited)).toEqual([false, true]) // only Bluesky counts them
})

test('pictures changed on the way: Mastodon is told, and Bluesky keeps its one edit', async () => {
  const s = await setup()
  const id = s.publish('one')
  const calls = [held<typeof OK>(), held<typeof OK>()]
  s.mastodon.send.mockImplementationOnce(calls[0].answer)
  s.bluesky.send.mockImplementationOnce(calls[1].answer)
  await s.send(id, s.both())
  s.edit(id, 'one', [{ id: s.repo.pictures.add(s.ann.id, smallPicture, 1e9, s.iso())!, alt: '' }])
  for (const c of calls) c.release(OK)
  await s.settled()
  expect(s.mastodon.edit.mock.calls[0][2].pictures).toHaveLength(1)
  expect(s.bluesky.edit).not.toHaveBeenCalled()
  expect(s.net.copiesOf(id)[1].edited).toBe(false)
})

test('after an unclear end the older text may be what is there: it is corrected', async () => {
  const s = await setup()
  const id = s.publish('one')
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never)
  await s.send(id)
  s.edit(id, 'two')
  await s.after(MIN)
  expect([s.texts(s.mastodon.send), s.texts(s.mastodon.edit, 2)]).toEqual([['one', 'two'], ['two']])
})

test('deleted while its copy was on the way: the copy goes too', async () => {
  const s = await setup()
  const id = s.publish()
  const call = held<typeof OK>()
  s.mastodon.send.mockImplementationOnce(call.answer)
  await s.send(id)
  s.remove(id)
  call.release(OK)
  await s.settled()
  expect(s.mastodon.remove.mock.calls.map((c) => c[1])).toEqual([{ remoteId: '7', url: 'https://m.example/@ann/7' }])
  expect(s.net.copiesOf(id)).toEqual([])
  // If that fails, the member hears of it.
  const left = s.publish()
  const second = held<typeof OK>()
  s.mastodon.send.mockImplementationOnce(second.answer)
  s.mastodon.remove.mockResolvedValueOnce(LATER as never)
  await s.send(left)
  s.remove(left)
  second.release(OK)
  await s.settled()
  expect(s.net.openOnes(s.ann.id)).toMatchObject([{ postId: left, state: 'sent', postGone: true }])
})

test('deleted before the next attempt: nothing is sent, and nothing is left', async () => {
  const s = await setup()
  const id = s.publish(), other = s.publish()
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(id)
  s.remove(id)
  s.out.build.mockImplementationOnce(async () => { s.remove(other); return null })
  await s.send(other)
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(1)
  expect(s.net.openOnes(s.ann.id)).toEqual([])
  expect(s.net.copiesOf(other)).toEqual([])
})

// ---- editing -------------------------------------------------------------------

test('Mastodon gets every edit; Bluesky the text, once, within five minutes', async () => {
  const s = await setup()
  const id = s.publish('one')
  await s.send(id, s.both())
  const change = async (text: string, pictures?: { id: string; alt: string }[]) => { s.edit(id, text, pictures); s.w.editCopies(id, s.both()); await s.settled() }
  await s.after(MIN)
  await change('one', [{ id: s.repo.pictures.add(s.ann.id, smallPicture, 1e9, s.iso())!, alt: '' }]) // not for Bluesky
  await change('two')
  await change('three')
  expect([s.texts(s.mastodon.edit, 2), s.texts(s.bluesky.edit, 2)]).toEqual([['one', 'two', 'three'], ['two']])
  expect(s.bluesky.edit.mock.calls[0][2]).toMatchObject({ pictures: [], card: null })
  const late = s.publish('one')
  await s.send(late, s.both())
  await s.after(5 * MIN + 1)
  s.edit(late, 'two')
  s.w.editCopies(late, s.both())
  await s.settled()
  expect([s.mastodon.edit.mock.calls.length, s.bluesky.edit.mock.calls.length]).toEqual([4, 1])
  expect(s.net.copiesOf(late)[1].edited).toBe(false)
})

test('two edits do not overtake each other, and the last text wins', async () => {
  const s = await setup()
  const id = s.publish('one')
  await s.send(id)
  const call = held<Outcome<Sent>>()
  s.mastodon.edit.mockImplementationOnce(call.answer)
  for (const text of ['two', 'three', 'four']) { s.edit(id, text); s.w.editCopies(id, [s.session('mastodon')]); await s.settled() }
  expect(s.mastodon.edit).toHaveBeenCalledTimes(1)
  call.release(OK)
  await s.settled()
  expect(s.texts(s.mastodon.edit, 2)).toEqual(['two', 'four'])
})

test('an edit that found nobody is tried again, on Bluesky only within the five minutes', async () => {
  const s = await setup()
  const id = s.publish('one')
  await s.send(id, s.both())
  s.edit(id, 'two')
  s.mastodon.edit.mockResolvedValueOnce(LATER).mockResolvedValueOnce(UNCLEAR)
  s.bluesky.edit.mockResolvedValue(LATER)
  s.w.editCopies(id, s.both())
  await s.settled()
  await s.after(MIN)
  expect([s.mastodon.edit.mock.calls.length, s.bluesky.edit.mock.calls.length]).toEqual([2, 2])
  await s.after(5 * MIN)
  expect([s.mastodon.edit.mock.calls.length, s.bluesky.edit.mock.calls.length]).toEqual([3, 2])
  expect(s.state(id)).toEqual({ mastodon: 'sent', bluesky: 'sent' })
  await s.after(HOUR)
  expect(vi.getTimerCount()).toBe(0)
})

test('the author can see that a change did not arrive, until one does', async () => {
  const s = await setup()
  const id = s.publish('one')
  await s.send(id)
  const change = async (text: string, end: Outcome<Sent>) => {
    s.edit(id, text)
    s.mastodon.edit.mockResolvedValueOnce(end)
    s.w.editCopies(id, [s.session('mastodon')])
    await s.settled()
    return s.row(id)
  }
  expect(await change('two', NO)).toMatchObject({ state: 'sent', why: 'no' })
  expect(await change('three', LATER)).toMatchObject({ state: 'sent', why: 'busy' })
  await s.after(MIN)
  expect(s.row(id)).toMatchObject({ state: 'sent', why: null })
})

test('another account is not used for a copy, though its number may be the same', async () => {
  const s = await setup()
  const id = s.publish('one')
  await s.send(id)
  s.net.drop(s.ann.id, 'mastodon')
  s.connect('mastodon', s.unlock, { server: 'https://other.example' })
  s.edit(id, 'two')
  s.w.editCopies(id, [s.session('mastodon')])
  await s.settled()
  expect((await s.w.removeCopies(id, [s.session('mastodon')])).map((c) => c.network)).toEqual(['mastodon'])
  expect([s.mastodon.edit.mock.calls.length, s.mastodon.remove.mock.calls.length]).toEqual([0, 0])
})

// ---- deleting ------------------------------------------------------------------

test('both networks are asked at the same time, and what is gone there is forgotten here', async () => {
  const s = await setup()
  const id = s.publish()
  await s.send(id, s.both())
  const calls = [held<Outcome<null>>(), held<Outcome<null>>()]
  s.mastodon.remove.mockImplementationOnce(calls[0].answer)
  s.bluesky.remove.mockImplementationOnce(calls[1].answer)
  const left = s.w.removeCopies(id, s.both())
  await s.settled()
  expect([s.mastodon.remove.mock.calls.length, s.bluesky.remove.mock.calls.length]).toEqual([1, 1])
  calls[0].release({ ok: null }); calls[1].release({ later: 'busy' })
  expect((await left).map((c) => [c.network, c.state, c.url])).toEqual([['bluesky', 'sent', 'https://m.example/@ann/7']])
  expect(s.state(id)).toEqual({ bluesky: 'sent' })
})

test('ten seconds at most, and an answer that comes later still counts', async () => {
  const s = await setup()
  const id = s.publish()
  await s.send(id)
  const call = held<Outcome<null>>()
  s.mastodon.remove.mockImplementationOnce(call.answer)
  let left: unknown[] | undefined
  void s.w.removeCopies(id, s.both()).then((v) => { left = v })
  await s.after(9_999)
  expect(left).toBeUndefined()
  await s.after(1)
  expect(left).toHaveLength(1)
  s.remove(id)
  call.release({ ok: null })
  await s.settled()
  expect(s.net.copiesOf(id)).toEqual([])
})

test('a copy on its way is waited for and deleted, also when it arrives too late', async () => {
  const s = await setup()
  for (const wait of [0, 11_000]) {
    const id = s.publish()
    const call = held<typeof OK>()
    s.mastodon.send.mockImplementationOnce(call.answer)
    await s.send(id)
    const left = s.w.removeCopies(id, [])
    await s.after(wait)
    call.release(OK)
    await s.settled()
    expect((await left).map((c) => c.state)).toEqual(wait ? ['sending'] : [])
    expect(s.net.copiesOf(id)).toEqual([])
  }
  expect(s.mastodon.remove).toHaveBeenCalledTimes(2)
})

test('deleting ends waiting retries; without a connection a copy is left', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(id, s.both())
  expect((await s.w.removeCopies(id, [])).map((c) => c.network)).toEqual(['bluesky'])
  expect([s.state(id), vi.getTimerCount()]).toEqual([{ bluesky: 'sent' }, 0])
  const unclear = s.publish()
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never)
  await s.send(unclear)
  expect((await s.w.removeCopies(unclear, s.both())).map((c) => c.state)).toEqual(['unclear'])
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(2)
})

// ---- try again, disconnect, stop -----------------------------------------------

test('two clicks on "Try again" send once', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValueOnce(NO as never)
  await s.send(id)
  expect([s.w.tryAgain(id, s.session('mastodon')), s.w.tryAgain(id, s.session('mastodon'))]).toEqual([true, false])
  expect(s.state(id)).toEqual({ mastodon: 'sending' })
  await s.settled()
  expect(s.mastodon.send).toHaveBeenCalledTimes(2)
  expect(s.state(id)).toEqual({ mastodon: 'sent' })
  expect([s.w.tryAgain(id, s.session('mastodon')), s.w.tryAgain('nothing', s.session('mastodon'))]).toEqual([false, false])
})

test('"Try again" takes the place of a waiting repetition, and corrects an older text', async () => {
  const s = await setup()
  const id = s.publish('one')
  s.mastodon.send.mockResolvedValueOnce(UNCLEAR as never)
  await s.send(id)
  s.edit(id, 'two')
  expect(s.w.tryAgain(id, s.session('mastodon'))).toBe(true)
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(2)
  expect(s.texts(s.mastodon.edit, 2)).toEqual(['two'])
})

test('disconnecting ends what waits and gives the access back', async () => {
  const s = await setup()
  const [waits, onWay] = [s.publish(), s.publish()]
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(waits)
  const call = held<typeof OK>()
  s.mastodon.send.mockImplementationOnce(call.answer)
  await s.send(onWay)
  const mine = s.session('mastodon')
  await s.w.disconnect(s.ann.id, 'mastodon', mine)
  expect(s.mastodon.signOut.mock.calls).toEqual([[mine]])
  expect(s.session('mastodon')).toBeNull()
  expect(s.row(waits)).toMatchObject({ state: 'refused', why: 'disconnected' })
  call.release(LATER as never)
  await s.settled()
  expect(s.state(onWay)).toEqual({ mastodon: 'refused' })
  s.connect('mastodon')
  await s.after(HOUR)
  expect([s.mastodon.send.mock.calls.length, vi.getTimerCount()]).toEqual([2, 0])
})

test('a connection that ended meanwhile ends the retry', async () => {
  const s = await setup()
  const id = s.publish()
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(id)
  s.session('mastodon').over()
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(1)
  expect(s.row(id)).toMatchObject({ state: 'refused', why: 'disconnected' })
})

test('stop ends the timers and waits for what is on its way; nothing new begins', async () => {
  const s = await setup()
  const [waits, onWay] = [s.publish(), s.publish()]
  s.mastodon.send.mockResolvedValueOnce(LATER as never)
  await s.send(waits)
  const call = held<typeof OK>()
  s.mastodon.send.mockImplementationOnce(call.answer)
  await s.send(onWay)
  let stopped = false
  void s.w.stop().then(() => { stopped = true })
  await s.settled()
  expect([stopped, vi.getTimerCount()]).toEqual([false, 0])
  call.release(OK)
  await s.settled()
  expect([stopped, s.state(onWay), s.state(waits)]).toEqual([true, { mastodon: 'sent' }, { mastodon: 'waiting' }])
  await s.send(s.publish())
  await s.after(HOUR)
  expect(s.mastodon.send).toHaveBeenCalledTimes(2)
})

test('stopped with the database closed under it: no noise', async () => {
  const s = await setup()
  const call = held<typeof OK>()
  s.mastodon.send.mockImplementationOnce(call.answer)
  await s.send(s.publish())
  const end = s.w.stop()
  s.repo.close()
  call.release(OK)
  await end
  expect(log).not.toHaveBeenCalled()
})

// ---- what comes back -----------------------------------------------------------

const mia: Person = { person: 'mia@fern.example', name: 'Mia', handle: 'mia@fern.example', profile: 'https://fern.example/@mia' }
const answer = (id: string, text = id): NetworkAnswer => ({ id, parentId: '7', ...mia, text, url: `https://fern.example/@mia/${id}`, publishedAt: '2026-12-30T10:00:00.000Z' })

async function withCopy() {
  const s = await setup()
  const id = s.publish()
  await s.send(id)
  s.time.at += 5 * MIN
  const texts = () => s.net.cameBack(id).items.map((a) => a.text ?? a.kind)
  const again = async () => { s.time.at += HOUR; await s.w.readAnswers() }
  return { ...s, id, stored: texts, again, reader: s.answers.mastodon }
}

test('due copies are read one after the other', async () => {
  const s = await withCopy()
  await s.send(s.publish(), s.both())
  s.time.at += 5 * MIN
  const first = held<Thread>()
  s.reader.thread.mockImplementationOnce(first.answer)
  const done = Promise.all([s.w.readAnswers(), s.w.readAnswers()])
  await s.settled()
  expect([s.reader.thread.mock.calls.length, s.answers.bluesky.thread.mock.calls.length]).toEqual([1, 0])
  first.release({ ...nothing, answers: [answer('1')] })
  await done
  expect([s.reader.thread.mock.calls.length, s.answers.bluesky.thread.mock.calls.length]).toEqual([2, 1])
  expect(s.stored()).toEqual(['1'])
})

test('a missing answer is asked for by itself, and goes only if the network says it is gone', async () => {
  const s = await withCopy()
  s.reader.thread.mockResolvedValueOnce({ ...nothing, answers: ['1', '2', '3', '4', '5'].map((id) => answer(id)) })
  await s.w.readAnswers()
  s.reader.thread.mockResolvedValueOnce({ ...nothing, answers: [answer('1', 'new')], notTaken: ['2'] })
  s.reader.one.mockResolvedValueOnce('gone').mockResolvedValueOnce(answer('4', 'changed')).mockResolvedValueOnce('not taken')
  await s.again()
  expect(s.reader.one.mock.calls.map((c) => c[1])).toEqual(['3', '4', '5'])
  expect(s.stored()).toEqual(['new', 'changed'])
  await s.again() // no answer for the first one: nothing goes, and the rest of the turn is left out
  expect(s.reader.one).toHaveBeenCalledTimes(4)
  expect(s.stored()).toEqual(['new', 'changed'])
})

test('names are asked for only when a number changed, and again if they did not come', async () => {
  const s = await withCopy()
  const says = (likes: number, shares: number) => s.reader.thread.mockResolvedValueOnce({ ...nothing, likes, shares })
  const asked = () => s.reader.people.mock.calls.splice(0).map((c) => c[1])
  says(2, 1)
  s.reader.people.mockResolvedValueOnce([mia]).mockResolvedValueOnce(null)
  await s.w.readAnswers()
  expect([asked(), s.stored(), s.net.cameBack(s.id).counts]).toEqual([['like', 'share'], ['like'], [{ network: 'mastodon', likes: 2, shares: 0 }]])
  says(2, 1)
  s.reader.people.mockResolvedValueOnce([mia])
  await s.again()
  expect([asked(), s.stored()]).toEqual([['share'], ['like', 'share']])
  says(2, 1)
  await s.again()
  says(0, 1) // none left: no need to ask who
  await s.again()
  expect([asked(), s.stored()]).toEqual([[], ['share']])
})

test('without an answer the turn is left out, also for the other copies at that server', async () => {
  const s = await withCopy()
  await s.send(s.publish(), s.both())
  s.time.at += 5 * MIN
  s.reader.thread.mockResolvedValueOnce(null)
  await s.w.readAnswers()
  expect([s.reader.thread.mock.calls.length, s.answers.bluesky.thread.mock.calls.length]).toEqual([1, 1])
  await s.w.readAnswers()
  expect(s.reader.thread).toHaveBeenCalledTimes(1)
  await s.again()
  expect(s.reader.thread).toHaveBeenCalledTimes(3)
})

test('a slow server gets half a minute, then the others have their turn', async () => {
  const s = await withCopy()
  s.reader.thread.mockResolvedValueOnce({ ...nothing, answers: Array.from({ length: 50 }, (_, i) => answer(`${i}`)) })
  await s.w.readAnswers()
  s.time.at += HOUR
  await s.send(s.publish(), s.both())
  s.time.at += 5 * MIN
  s.reader.thread.mockResolvedValue(nothing)
  s.reader.one.mockImplementation(async (_, id) => { s.time.at += 9_000; return answer(id) })
  await s.w.readAnswers()
  expect(s.reader.one).toHaveBeenCalledTimes(4)
  expect(s.reader.thread).toHaveBeenCalledTimes(2) // the other copy there waits
  expect(s.answers.bluesky.thread).toHaveBeenCalledTimes(1)
  expect(s.stored()).toHaveLength(50)
})

test('a failure in one copy does not hold up the others, and says nothing of it but where', async () => {
  const s = await withCopy()
  await s.send(s.publish(), s.both())
  s.time.at += 5 * MIN
  s.reader.thread.mockRejectedValueOnce(new Error('SECRET'))
  await s.w.readAnswers()
  expect(s.answers.bluesky.thread).toHaveBeenCalledTimes(1)
  expect(log.mock.calls).toEqual([['reading what came back from mastodon failed']])
})

test('it begins with start and ends with stop, which waits for the request on its way and stores nothing after it', async () => {
  const s = await withCopy()
  await s.after(HOUR)
  expect(s.reader.thread).not.toHaveBeenCalled()
  const call = held<Thread>()
  s.reader.thread.mockImplementationOnce(call.answer)
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  s.w.start()
  await s.after(MIN)
  expect(s.reader.thread).toHaveBeenCalledTimes(1)
  const end = s.w.stop()
  s.repo.close()
  call.release({ ...nothing, likes: 3, answers: [answer('1')] })
  await end
  expect([vi.getTimerCount(), log.mock.calls, s.reader.people.mock.calls]).toEqual([0, [], []])
})
