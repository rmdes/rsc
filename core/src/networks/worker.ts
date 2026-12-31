// Sends, changes and deletes the copies of posts on other networks, in the background (spec
// 2026-12-30-other-networks §3 to §5). The opened connections live only here and only as long
// as an attempt is on its way or waits: nothing else may hold them. Also reads, without any
// connection, what comes back to the copies (§6).
import { setImmediate as breathe } from 'node:timers/promises'
import { raceDeadline } from '../logical/acquisition.ts'
import type { AnswerReader, NetworkAnswer } from './answers.ts'
import type { Out, Version } from './out.ts'
import type { Copy, Found, NetworkStore, ReadJob } from './store.ts'
import type { Network, NetworkClient, Outcome, Sent, Session } from './types.ts'

const MINUTE_MS = 60_000
const AGAIN_AFTER = [1, 5, 15].map((m) => m * MINUTE_MS)
const REMEMBERED_MS = 60 * MINUTE_MS // how long Mastodon knows the key of a post
const BLUESKY_EDIT_MS = 5 * MINUTE_MS
const REMOVE_MS = 10_000
const AT_ONCE = 4
const READ_EVERY_MS = MINUTE_MS
const READ_MS = 30_000 // for one copy: others wait behind it

const DISCONNECTED = 'disconnected' // as in store.ts
const OURS = 'Something went wrong on this site.'
const POST_GONE = 'The post was deleted.'

// mayRepeat: whether `send` may be tried again after an unclear end. Without it: always, as
// the client looks itself whether the post is there.
export type Client = NetworkClient & { mayRepeat?(s: Session): boolean }

// The work on one copy. Never two at once for the same.
interface Run {
  postId: string
  session: Session
  what: 'send' | 'edit'
  tries: number
  working: Promise<void> | null
  timer?: NodeJS.Timeout
  stop: string | null // why nothing more may be sent
  removed: boolean // the post is being deleted
  again: boolean // changed once more while an edit was on its way
  claimed?: Copy // "Try again" has taken the row already
  mayBeThere: boolean // an attempt ended unclear
  unclearSince: number | null // when the first such attempt of this run began
  there: Version | 'unknown' | null // what that attempt may have left there
  editClaimed: boolean
}

export function createNetworkWorker({ store, out, clients, answers, now = Date.now }: {
  store: NetworkStore
  out: Out
  clients: Partial<Record<Network, Client>>
  answers: Record<Exclude<Network, 'site'>, AnswerReader>
  now?: () => number
}) {
  const runs = new Map<string, Run>()
  const queue: (() => void)[] = []
  let active = 0
  let stopped = false

  // Never the error itself: it could carry a key.
  const failed = (network: Network): void => { if (!stopped) console.error(`a copy on ${network} failed unexpectedly`) }
  const keyOf = (postId: string, network: Network): string => `${postId} ${network}`
  const copyOf = (postId: string, network: Network): Copy | undefined => store.copiesOf(postId).find((c) => c.network === network)
  // Mastodon servers number their accounts, so the same number elsewhere is somebody else's post.
  const fits = ({ link }: Session, c: Copy): boolean =>
    link.network === c.network && link.memberId === c.memberId && link.accountId === c.accountId && (c.network !== 'mastodon' || link.server === c.server)

  const newRun = (postId: string, session: Session, what: Run['what'], over: Partial<Run> = {}): Run => ({
    postId, session, what, tries: 0, working: null, stop: null, removed: false, again: false, mayBeThere: false, unclearSince: null, there: null, editClaimed: false, ...over,
  })

  // Clients do not throw; if one does, nobody knows what happened there.
  async function ask<T>(network: Network, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    try {
      return await work()
    } catch {
      failed(network)
      return { unclear: OURS }
    }
  }

  async function takeBack(session: Session, copy: { postId: string; remoteId: string; url: string | null }): Promise<void> {
    const { network, memberId } = session.link
    const end = await ask(network, () => clients[network]!.remove(session, { remoteId: copy.remoteId, url: copy.url ?? '' }))
    if ('ok' in end) store.forget(copy.postId, network, memberId)
  }

  // The newest version, also if the post changes while it is made.
  async function build(run: Run, copy: Copy, textOnly = false) {
    for (;;) {
      const made = await out.build(run.postId, copy.network, copy, textOnly)
      const is = out.version(run.postId)
      if (!made || !is || (is.text === made.version.text && is.pictures === made.version.pictures)) return is && made
    }
  }

  function later(run: Run): boolean {
    const wait = AGAIN_AFTER[run.tries]
    if (stopped || run.stop !== null || run.removed || wait === undefined) return false
    run.tries++
    run.timer = setTimeout(() => {
      run.timer = undefined
      start(run)
    }, wait)
    return true
  }

  async function send(run: Run): Promise<void> {
    const { postId, session } = run, { network, memberId } = session.link, client = clients[network]!
    const mayRepeat = (): boolean => run.unclearSince === null || (now() - run.unclearSince < REMEMBERED_MS && (client.mayRepeat?.(session) ?? true))
    if (!mayRepeat()) return
    const copy = run.claimed ?? store.claim(postId, session.link, run.mayBeThere)
    run.claimed = undefined
    if (!copy) return store.giveUp(postId, network, DISCONNECTED)

    let end: Outcome<Sent>, version: Version | null = null, gone = false, pictures: string | null = null
    const began = now()
    try {
      const made = await build(run, copy)
      gone = !made || run.removed
      if (!made || run.removed) end = { refused: POST_GONE }
      else if (run.stop !== null) end = { refused: run.stop }
      else {
        version = made.version
        pictures = version.pictures
        end = await ask(network, () => client.send(session, made.post))
      }
    } catch {
      failed(network)
      end = { later: OURS } // before anything was sent
    }

    if ('ok' in end) {
      store.settle(postId, network, end, new Date(now()).toISOString())
      store.notePictures(postId, network, pictures)
      return sent(run, end.ok, run.there ?? version!)
    }
    if ('unclear' in end) {
      run.mayBeThere = true
      run.unclearSince ??= began
      run.there ??= version
    }
    const [why] = Object.values(end) as string[]
    const again = !('refused' in end) && mayRepeat() && later(run)
    // An earlier attempt may have got there, whatever this one says.
    store.settle(postId, network, run.mayBeThere ? { unclear: why } : again ? { later: why } : { refused: why })
    if (gone && !run.mayBeThere) store.forget(postId, network, memberId)
  }

  // Much can happen while a copy is on its way.
  async function sent(run: Run, at: Sent, there: Version | 'unknown'): Promise<void> {
    const is = out.version(run.postId)
    if (!is || run.removed) return takeBack(run.session, { postId: run.postId, ...at })
    const text = there === 'unknown' ? is.edited : is.text !== there.text
    const pictures = there === 'unknown' ? is.edited : is.pictures !== there.pictures
    if (!text && (!pictures || run.session.link.network === 'bluesky')) return
    Object.assign(run, { what: 'edit', tries: 0 })
    await edit(run)
  }

  async function edit(run: Run): Promise<void> {
    const { postId, session } = run, { network } = session.link
    const copy = copyOf(postId, network)
    if (copy?.state !== 'sent') return
    const onBluesky = network === 'bluesky'
    if (onBluesky) {
      if (now() - Date.parse(copy.sentAt!) > BLUESKY_EDIT_MS) return
      if (!run.editClaimed && !store.claimEdit(postId, network)) return
      run.editClaimed = true
    }
    let end: Outcome<Sent>
    const at = { remoteId: copy.remoteId!, url: copy.url ?? '' }
    try {
      const made = await build(run, copy, onBluesky)
      // Whoever deletes the post has seen this copy and deals with it.
      if (!made || run.removed || run.stop !== null) return
      end = await ask(network, () => clients[network]!.edit(session, at, made.post))
      if ('ok' in end) {
        store.notePictures(postId, network, made.version.pictures)
        store.moved(postId, network, end.ok)
      }
    } catch {
      failed(network)
      end = { later: OURS }
    }
    store.noteEdit(postId, network, 'ok' in end ? null : (Object.values(end)[0] as string))
    if ('ok' in end) run.editClaimed = false
    // To write the same text twice does no harm, so an unclear end is no matter here.
    else if (!('refused' in end)) later(run)
  }

  async function turn(run: Run): Promise<void> {
    if (active >= AT_ONCE) await new Promise<void>((resume) => queue.push(resume)) // inherits the place
    else active++
    try {
      if (!stopped) await (run.what === 'send' ? send(run) : edit(run))
    } catch {
      failed(run.session.link.network)
    } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }

  function start(run: Run): void {
    const key = keyOf(run.postId, run.session.link.network)
    runs.set(key, run)
    run.working = turn(run).then(() => {
      run.working = null
      const again = run.again && !run.timer && !run.removed && run.stop === null && !stopped
      run.again = false // an attempt that waits takes the newest version anyway
      if (again) {
        Object.assign(run, { what: 'edit', tries: 0 })
        start(run)
      } else if (!run.timer && runs.get(key) === run) runs.delete(key)
    })
  }

  // Nothing more is sent. What is on its way ends, and looks at `over` then.
  function end(run: Run, over: { stop: string } | { removed: true }): void {
    Object.assign(run, over)
    if (!run.timer) return
    clearTimeout(run.timer)
    run.timer = undefined
    runs.delete(keyOf(run.postId, run.session.link.network))
  }

  // ---- what comes back ----

  let reading: Promise<void> | null = null
  let readTimer: NodeJS.Timeout | undefined

  // False: the network did not answer, or asks to wait. What was read until then counts.
  async function read(job: ReadJob): Promise<boolean> {
    const from = answers[job.network as Exclude<Network, 'site'>], until = now() + READ_MS
    const thread = await from.thread(job)
    if (!thread) return false
    const found: Found = { answers: [...thread.answers], gone: [...thread.notTaken] }
    const there = new Set([...thread.answers.map((a) => a.id), ...thread.notTaken])
    let answered = true
    // Missing is not gone: a server does not show everything it has.
    for (const id of stopped ? [] : store.answerIds(job)) {
      if (there.has(id)) continue
      if (now() > until) {
        answered = job.network === 'bluesky' // one address for everybody's copies: slow is no reason to skip them all
        break
      }
      const one: NetworkAnswer | string | null = await from.one(job, id)
      if (stopped) break
      if (one === null) {
        answered = false
        break
      }
      if (typeof one === 'string') found.gone.push(id)
      else found.answers.push(one)
    }
    for (const [kind, number] of [['like', 'likes'], ['share', 'shares']] as const) {
      const count = thread[number]
      if (stopped || !answered || count === job[number]) continue
      const people = count ? await from.people(job, kind) : []
      if (people) found[number] = { count, people }
      else answered = false // the number stays as it was, so the names are asked for again
    }
    if (!stopped) store.saveRead(job, found, new Date(now()).toISOString())
    return answered
  }

  // Every copy that is due, one after the other. Never rejects.
  async function readAll(): Promise<void> {
    const silent = new Set<string>() // servers that are left alone until the next turn of their copies
    try {
      for (let job; !stopped && (job = store.takeDue(new Date(now())));) {
        const host = job.network === 'bluesky' ? 'bluesky' : job.server // one public address for all of Bluesky
        try {
          if (!silent.has(host) && !(await read(job))) silent.add(host)
        } catch {
          if (!stopped) console.error(`reading what came back from ${job.network} failed`)
        }
        await breathe()
      }
    } catch {
      if (!stopped) console.error('reading what came back failed')
    }
  }
  // A second call waits for the first.
  const readAnswers = (): Promise<void> => (reading ??= readAll().finally(() => { reading = null }))

  return {
    readAnswers,
    start(): void {
      readTimer = setInterval(() => void readAnswers(), READ_EVERY_MS)
    },

    // Right after publishing. Never throws. form: the id of the form that was sent.
    sendCopies(postId: string, form: string, sessions: Session[]): void {
      for (const session of sessions) {
        const { network, memberId, browser } = session.link
        if (stopped || !clients[network]) continue
        try {
          if (store.begin({ postId, memberId, browser, form, networks: [network], ...out.answered(postId, network) }).length) start(newRun(postId, session, 'send'))
        } catch {
          failed(network)
        }
      }
    },

    // After the post was changed. Never throws. A copy that is still on its way, or waits to be
    // tried again, takes the change by itself.
    editCopies(postId: string, sessions: Session[]): void {
      for (const session of sessions) {
        const { network } = session.link
        if (stopped || !clients[network]) continue
        try {
          const copy = copyOf(postId, network)
          if (copy?.state !== 'sent' || !fits(session, copy)) continue
          const run = runs.get(keyOf(postId, network))
          if (!run && network === 'bluesky' && !out.textChangedSince(postId, copy.sentAt!)) continue
          if (run?.working) run.again = true
          else if (run) {
            clearTimeout(run.timer)
            Object.assign(run, { timer: undefined, tries: 0 })
            start(run)
          } else start(newRun(postId, session, 'edit'))
        } catch {
          failed(network)
        }
      }
    },

    // Before the post is deleted, or after it for what was left. Answers, after ten seconds at the
    // most, with the copies that are or may be there still.
    async removeCopies(postId: string, sessions: Session[]): Promise<Copy[]> {
      const there = (c: Copy): boolean => c.state !== 'waiting' && c.state !== 'refused'
      const work = store.copiesOf(postId).map(async (copy) => {
        const { network, state, memberId, remoteId } = copy
        const run = runs.get(keyOf(postId, network))
        if (run) end(run, { removed: true })
        if (!there(copy)) store.forget(postId, network, memberId)
        else if (state === 'sending') await run?.working // it deletes its copy itself
        const session = sessions.find((s) => fits(s, copy))
        if (state === 'sent' && session && clients[network]) await takeBack(session, { postId, remoteId: remoteId!, url: copy.url })
      })
      await raceDeadline(Promise.all(work), REMOVE_MS).catch(() => {})
      return store.copiesOf(postId).filter(there)
    },

    // False: there is nothing to try again, or another click was first.
    tryAgain(postId: string, session: Session): boolean {
      const { network } = session.link
      const was = copyOf(postId, network)
      const claimed = stopped || !was || !clients[network] ? undefined : store.claim(postId, session.link, true)
      if (!claimed) return false
      const waits = runs.get(keyOf(postId, network))
      if (waits) end(waits, { stop: DISCONNECTED })
      const unclear = was!.state === 'unclear'
      start(newRun(postId, session, 'send', { claimed, mayBeThere: unclear, there: unclear ? 'unknown' : null }))
      return true
    },

    // For all browsers of the member. session: as far as this browser can open it.
    async disconnect(memberId: string, network: Network, session: Session | null): Promise<void> {
      for (const run of [...runs.values()]) if (run.session.link.memberId === memberId && run.session.link.network === network) end(run, { stop: DISCONNECTED })
      store.drop(memberId, network)
      if (session) await clients[network]?.signOut(session)
    },

    // What waits is given up at the next start (NetworkStore.restart).
    async stop(): Promise<void> {
      stopped = true
      clearInterval(readTimer)
      const all = [...runs.values()]
      for (const run of all) clearTimeout(run.timer)
      runs.clear()
      await Promise.all([...all.map((run) => run.working), reading])
    },
  }
}
export type NetworkWorker = ReturnType<typeof createNetworkWorker>
