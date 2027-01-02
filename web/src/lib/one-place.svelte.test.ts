// @vitest-environment client
import { body } from '../../test/tiny-dom.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { newDraft, type Draft, type DraftPicture, type DraftStore } from './drafts.ts'
import { CUT, LOST } from './share.ts'

// A draft is open in one place of a page: New's window, the form below a post or on its page, or the page /new.
type Any = any // eslint-disable-line
const box = vi.hoisted(() => ({ store: null as unknown as DraftStore, text: [] as Any[], ticks: [] as Any[], fields: [] as Any[], pictures: [] as Any[], types: [] as Any[], list: [] as Any[], look: null as Any }))
vi.mock('./drafts.ts', async (real) => {
	const all = ['all', 'get', 'put', 'change', 'remove'] as const
	return { ...(await real<typeof import('./drafts.ts')>()), idb: Object.fromEntries(all.map((k) => [k, (...a: unknown[]) => (box.store[k] as Any)(...a)])) }
})
// What the components give their fields. The last one is the one that is there.
const into = (list: Any[]) => ({ default: (_: unknown, props: Any) => void list.push(props) })
const none = { default: () => {} }
vi.mock('./MarkdownComposer.svelte', () => into(box.text))
vi.mock('./PictureFields.svelte', () => into(box.pictures))
vi.mock('./NewFields.svelte', () => into(box.fields))
vi.mock('./CopyTicks.svelte', () => into(box.ticks))
vi.mock('./PageCard.svelte', () => none)
vi.mock('./PasteAddress.svelte', () => none)
vi.mock('./EventChoice.svelte', () => none)
vi.mock('./TypePicker.svelte', () => into(box.types))
vi.mock('./DraftList.svelte', () => into(box.list))
vi.mock('./SubscribeForm.svelte', () => none)
vi.mock('$app/forms', () => ({ enhance: (_: unknown, submit: unknown) => void (box.look = submit) }))
vi.mock('$app/state', () => ({ page: { data: { me: { user: { id: 'u1' }, pictures: { perPost: 4, maxMb: 10 } } } } }))
vi.mock('$app/navigation', () => ({ goto: async () => {}, invalidateAll: async () => {} }))
const { memory } = await import('./drafts.ts')
const { drafts } = await import('./drafts.svelte.ts')
const { default: InlineEditor } = await import('./InlineEditor.svelte')
const { default: ComposerDialog } = await import('./ComposerDialog.svelte')
const { composer } = await import('./composer.svelte.ts')
const { default: NewPage } = await import('../routes/new/+page.svelte')

const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r)); flushSync(); await tick() } }
const picture = { file: new Blob(['x']), name: 'a.jpg', alt: '' }
let app: Any, went: FormData[]
beforeEach(async () => {
	vi.stubGlobal('BroadcastChannel', class { postMessage() {} })
	const kept = new Map<string, string>()
	vi.stubGlobal('sessionStorage', new Proxy({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (_, k) => ({ configurable: true, enumerable: true, value: kept.get(k as string) }) }))
	went = []
	vi.stubGlobal('fetch', async (_: string, { body }: { body: FormData }) => (went.push(body), Response.json({ ok: true, id: 'p', held: false, location: '/post/p' })))
	box.store = memory()
	drafts.went = []
	drafts.note = ''
	box.ticks.length = box.text.length = box.fields.length = box.pictures.length = 0
	drafts.taken = ''
	await drafts.begin('u1')
})
afterEach(async () => {
	if (app) await unmount(app)
	app = undefined
	vi.unstubAllGlobals()
})
const put = async (over: Partial<Draft>, pictures: DraftPicture[] = []) => {
	const d = newDraft('u1', over)
	await drafts.save(d, pictures)
	return d
}
const press = async (form: string) => { body.find((e) => e.nodeName === 'form' && e.getAttribute(form.startsWith('#') ? 'id' : 'class')!.includes(form.replace('#', '')))!.dispatchEvent(new Event('submit', { cancelable: true })); await settle() }
const shown = () => body.textContent
const text = () => box.text.at(-1), fields = () => box.fields.at(-1)
// New's window takes it, changes it, and is closed.
async function inNew(id: string, content: string, state: Draft['state'] = 'open') {
	const got = (await drafts.take(id))!
	await settle()
	await drafts.save({ ...got.draft, content, state, written: Date.now() + 1 })
	return async () => { drafts.taken = ''; await settle() }
}
const write = async (to: Any, v: string) => { to.value = v; await settle() }

const around = (who: object | undefined) => (who ? { context: new Map([['rsc:who', () => who]]) } : {})
async function below(kind: 'reply' | 'quote', who?: object) {
	const props = $state({ id: 'p1', kind, words: 'x', sent: () => {}, waits: () => {}, close: () => {} })
	app = mount(InlineEditor as Any, { target: body as Any, props, ...around(who) })
	await settle()
	return props
}
test('a reply that New opened: the form below lets go, and has the words of New afterwards', async () => {
	const d = await put({ type: 'reply', about: { post: 'p1' }, content: 'reply one' })
	await below('reply')
	expect(text().value).toBe('reply one')
	await write(text(), 'reply one, longer')
	const close = await inNew(d.id, 'finished in New')
	expect(text().value).toBe('')
	await close()
	expect(text().value).toBe('finished in New')
	await press('composer')
	expect([went.length, went[0].get('content'), drafts.list]).toEqual([1, 'finished in New', []])
})

test('a reply that New sent, deleted or left waiting: the form below begins empty', async () => {
	for (const how of ['gone', 'waits'] as const) {
		const d = await put({ type: 'reply', about: { post: 'p1' }, content: 'reply one' })
		await below('reply')
		const close = await inNew(d.id, 'two', how === 'waits' ? 'waiting' : 'open')
		if (how === 'gone') await drafts.remove(d.id)
		await close()
		expect(text().value).toBe('')
		await write(text(), 'another')
		expect(drafts.list.map((x) => [x.content, x.state]).sort()).toEqual(how === 'waits' ? [['another', 'open'], ['two', 'waiting']] : [['another', 'open']])
		for (const x of [...drafts.list]) await drafts.remove(x.id)
		await settle()
		await unmount(app)
		app = undefined
	}
})

test('only the form has the last words: New does not get older ones', async () => {
	const d = await put({ type: 'reply', about: { post: 'p1' }, content: 'kept' })
	await below('reply')
	const { change } = box.store
	box.store.change = async () => { throw new Error('full') }
	await write(text(), 'kept, and more')
	await expect(drafts.take(d.id)).rejects.toThrow('last words')
	box.store.change = change
	expect([text().value, drafts.taken]).toEqual(['kept, and more', ''])
})

test('Reply, then Quote below the same post: each has its own draft', async () => {
	await put({ type: 'quote', about: { post: 'p1' }, content: 'older quote' })
	const props = await below('reply')
	await write(text(), 'my reply')
	props.kind = 'quote'
	await settle()
	expect(text().value).toBe('older quote')
	await write(text(), 'newer quote')
	expect(drafts.list.map((d) => [d.type, d.content]).sort()).toEqual([['quote', 'newer quote'], ['reply', 'my reply']])
})

test('a refused one says why', async () => {
	await put({ type: 'reply', about: { post: 'p1' }, content: 'x', state: 'refused', why: 'That post is gone.', link: '/post/z' })
	await below('reply')
	expect(shown()).toContain('That post is gone. Look at it')
	expect(body.find((e) => e.getAttribute('href') === '/post/z')).toBeTruthy()
})

const at = (type: string, to = '', over: object = {}) => ({ type, to, origin: 'http://x', who: 'member', me: { user: { id: 'u1' }, isAnonymous: false, pictures: { perPost: 4, maxMb: 10 } }, site: { name: 'RSC' }, shared: false, text: '', cut: false, looked: to ? { kind: 'bare', url: to, why: 'x' } : null, ...over })
async function page(data: object, who?: object) {
	const props = $state({ data, form: null })
	app = mount(NewPage as Any, { target: body as Any, props, ...around(who) })
	await settle()
	return props
}

test('the page /new: New opened its draft, and it is that one afterwards', async () => {
	const d = await put({ content: 'old' })
	sessionStorage.setItem('rsc:here:new', d.id)
	await page(at('note'))
	expect(fields().content).toBe('old')
	const close = await inNew(d.id, 'longer in New')
	await close()
	expect(fields().content).toBe('longer in New')
	const waits = await inNew(d.id, 'waits', 'waiting')
	await waits()
	expect(fields().content).toBe('')
	fields().content = 'o'
	await settle()
	expect(drafts.list.map((x) => [x.content, x.state]).sort()).toEqual([['o', 'open'], ['waits', 'waiting']])
})

test('the page /new: what was chosen is there again after the address was asked for', async () => {
	const props = await page(at('note'))
	fields().pictured([picture])
	fields().ticked(['mastodon'], true)
	await settle()
	const before = box.fields.length
	props.data = at('reply')
	await settle()
	expect([shown().includes('Address of the page'), box.fields.length]).toEqual([true, before]) // not made anew: a picture may still be on its way in
	props.data = at('note')
	await settle()
	expect(box.fields.length).toBe(before)
	// Made anew, as where there is no form in between.
	props.data = at('reply', 'https://a.example/', { looked: { kind: 'post', id: 'p9' } })
	await settle()
	props.data = at('note')
	await settle()
	expect(box.fields.length).toBe(before + 1)
	expect([fields().kept.pictures, fields().kept.copies]).toEqual([[picture], ['mastodon']])
})

test('the page /new: an answer to one event is not chosen for another; the words come along', async () => {
	const [A, B] = ['https://a.example/', 'https://b.example/']
	for (const [to, goes] of [[A, 'yes'], [B, '']] as const) {
		const d = await put({ type: 'rsvp', about: { url: A }, goes: 'yes', content: 'see you' })
		sessionStorage.setItem('rsc:here:new', d.id)
		await page(at('rsvp', to))
		expect([fields().goes, fields().content]).toEqual([goes, 'see you'])
		await settle()
		expect(drafts.list.find((x) => x.id === d.id)).toMatchObject({ goes, about: { url: to } })
		await unmount(app)
		app = undefined
	}
})


// The rules of New's window hold in the other places too.
const ME = { user: { id: 'u1' }, isAnonymous: false, pictures: { perPost: 2, maxMb: 10 } }
const boxes = { form: 'f', member: 'u1', acts: null, networks: [] }
const ticks = () => box.ticks.at(-1)

test('the boxes and the member are those the layout remembers; without boxes the draft keeps its list', async () => {
	const d = await put({ type: 'reply', about: { post: 'p1' }, content: 'x', copies: ['site'] })
	const who = $state({ me: ME, mustLogInToPost: false, copies: boxes as object | undefined })
	await below('reply', who)
	expect([ticks().start, box.pictures.at(-1).limits.perPost]).toEqual([['site'], 2])
	who.copies = undefined // they say nothing from then on
	await write(text(), 'xy')
	expect(drafts.list[0]).toMatchObject({ id: d.id, content: 'xy', copies: ['site'] })
	await unmount(app)
	app = undefined
	sessionStorage.setItem('rsc:here:new', d.id)
	await page(at('note', '', { me: null }), { me: ME, mustLogInToPost: false, copies: boxes })
	expect([fields().kept.copies, fields().pictures.perPost]).toEqual([['site'], 2])
	fields().content = 'xyz'
	await settle()
	expect(drafts.list[0]).toMatchObject({ content: 'xyz', member: 'u1', copies: ['site'] })
})

test('nobody knows who it is: Post says so at once, nothing is written for a visitor, and the words are the member’s afterwards', async () => {
	await drafts.begin(null)
	const who = $state<Any>({ me: null, mustLogInToPost: false, unknown: true })
	await below('reply', who)
	await write(text(), 'typed')
	await press('composer')
	expect(shown()).toContain('cannot tell who you are')
	expect(shown()).not.toContain('Sending…')
	expect([await box.store.all(), went]).toEqual([[], []])
	Object.assign(who, { me: ME, unknown: false })
	await drafts.begin('u1')
	await settle()
	expect([text().value, drafts.list.map((x) => [x.content, x.member])]).toEqual(['typed', [['typed', 'u1']]])
})

test('the page /new, while nobody knows who it is: it says so, and goes on with what was typed', async () => {
	await drafts.begin(null)
	const who = $state<Any>({ me: null, mustLogInToPost: false, unknown: true })
	await page(at('note', '', { me: null }), who)
	expect(shown()).toContain('cannot tell who you are')
	expect(fields().shown).toBe(false) // the editor cannot measure itself where it is not seen
	fields().content = 'typed'
	await settle()
	await press('#new-form')
	expect([await box.store.all(), went]).toEqual([[], []])
	Object.assign(who, { me: ME, unknown: false })
	await drafts.begin('u1')
	await settle()
	expect(shown()).not.toContain('cannot tell who you are')
	expect(fields().shown).toBe(true)
	expect([fields().content, drafts.list.map((x) => [x.content, x.member])]).toEqual(['typed', [['typed', 'u1']]])
})

test('the page /new, core away for a known member: on with the address alone', async () => {
	await page(at('bookmark', 'https://a.example/x', { who: 'down', me: null, looked: null }), { me: ME, mustLogInToPost: false })
	expect(shown()).toContain('RSC reads the page when this goes out.')
	fields().content = 'later'
	await settle()
	expect(drafts.list[0].about).toEqual({ url: 'https://a.example/x' }) // not as read
})

const rests = () => !!body.find((e) => e.inert && e.getAttribute('aria-busy') === 'true')
test('while it is on its way the fields rest, and afterwards they do not; a box can still be closed', async () => {
	for (const where of ['below', '/new'] as const) {
		let go!: () => void
		vi.stubGlobal('fetch', () => new Promise((r) => (go = () => r(Response.json({ error: 'No.' }, { status: 400 })))))
		if (where === 'below') await below('reply')
		else await page(at('note'))
		if (where === 'below') text().value = 'words'
		else fields().content = 'words'
		await settle()
		expect(rests()).toBe(false)
		await press(where === 'below' ? 'composer' : '#new-form')
		expect(rests()).toBe(true)
		if (where === 'below') expect(body.find((e) => e.inert)!.find((e) => e.nodeName === 'button')).toBeUndefined()
		go()
		await settle()
		expect([rests(), shown().includes('No.')]).toEqual([false, true])
		for (const x of [...drafts.list]) await drafts.remove(x.id)
		await unmount(app)
		app = undefined
	}
})

test('a picture chosen just before the page goes is kept', async () => {
	await below('reply')
	await write(text(), 'x')
	box.pictures.at(-1).changed([picture])
	await unmount(app)
	app = undefined
	await settle()
	expect((await drafts.take(drafts.list[0].id))!.pictures).toHaveLength(1)
})

test('"Your post is out." stands in one place', async () => {
	await page(at('note'))
	fields().content = 'x'
	await settle()
	vi.stubGlobal('fetch', async () => { throw new TypeError('no connection') })
	await press('#new-form')
	expect(shown()).toContain("Saved in Drafts. It goes out when you're connected.")
	vi.stubGlobal('fetch', async () => Response.json({ ok: true, id: 'p', held: false, location: '/post/p' }))
	await drafts.flush()
	await settle()
	expect([drafts.went.length, drafts.note, shown().includes('is out'), shown().includes('Saved in')]).toEqual([1, '', false, false]) // the line on top says it
})

test('the page loads its data anew: the draft is still the same one', async () => {
	let who = $state.raw<object>({ me: ME, mustLogInToPost: false })
	const context = new Map([['rsc:who', () => who]])
	for (const where of ['below', '/new'] as const) {
		const props = $state({ id: 'p1', kind: 'reply', words: 'x', sent: () => {}, waits: () => {}, close: () => {}, data: at('note'), form: null })
		app = mount((where === 'below' ? InlineEditor : NewPage) as Any, { target: body as Any, props, context })
		await settle()
		const field = (v: string) => (where === 'below' ? (text().value = v) : (fields().content = v))
		field('words')
		await settle()
		who = { me: { ...ME }, mustLogInToPost: false }
		props.data = at('article')
		await settle()
		field('words, more')
		await settle()
		expect(drafts.list.map((d) => d.content), where).toEqual(['words, more'])
		await drafts.remove(drafts.list[0].id)
		await unmount(app)
		app = undefined
	}
})

test('the page /new: New made another thing of its draft. It stays as it is, and the page begins empty', async () => {
	const d = await put({ content: 'my note' })
	sessionStorage.setItem('rsc:here:new', d.id)
	await page(at('note'))
	const got = (await drafts.take(d.id))!
	await settle()
	await drafts.save({ ...got.draft, type: 'reply', about: { url: 'https://a.example/' }, written: Date.now() + 1 })
	drafts.taken = ''
	await settle()
	expect(fields().content).toBe('')
	fields().content = 'another'
	await settle()
	expect(drafts.list.map((x) => [x.type, x.content, x.about.url]).sort()).toEqual([['note', 'another', undefined], ['reply', 'my note', 'https://a.example/']])
})

async function theWindow(over: object = {}) {
	vi.stubGlobal('location', new URL('http://x/'))
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
	vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} })
	const props = $state<Any>({ link: '/new', action: '/?tab=local&/compose', me: ME, ...over })
	app = mount(ComposerDialog as Any, { target: body as Any, props })
	await settle()
	composer.ask = {}
	await settle()
	return props
}

test('New: a reply to the address of a post here goes on below that post', async () => {
	await below('reply') // it may be this very page
	const there = app
	await theWindow()
	box.types.at(-1).pick('reply')
	fields().content = 'my reply'
	await settle()
	await box.look({ cancel() {} })({ result: { type: 'success', data: { looked: { kind: 'post', id: 'p1' } } } })
	await settle()
	expect(drafts.list).toMatchObject([{ type: 'reply', content: 'my reply', about: { post: 'p1' } }])
	expect(text().value).toBe('my reply')
	await unmount(there)
	box.text.length = 0
	const inNew = app
	await below('reply') // or another
	expect(text().value).toBe('my reply')
	await unmount(inNew)
})

test('New: what was begun by a share is not one any more', async () => {
	const d = await put({ content: 'shared', shared: true })
	await theWindow()
	composer.ask = { list: true }
	await settle()
	await box.list.at(-1).open(d)
	await settle()
	expect(fields().content).toBe('shared')
	await press('composer')
	expect([went.length, went[0].get('shared')]).toEqual([1, null])
})

// Photos that the worker made a draft of: its id is in the address, and nobody owns it yet.
const photo = (id: string, over: object = {}) => at('photo', '', { shared: true, draft: id, lost: false, ...over })
const leavePage = async () => { await unmount(app); app = undefined }
test('the page /new, shared photos: logging in comes first, and then they are there, also after a reload', async () => {
	const d = newDraft('', { type: 'photo', shared: true, content: 'At the lake', why: '1 picture could not be read.' })
	await box.store.put(d, [picture])
	sessionStorage.setItem(`rsc:here:share:draft:${d.id}`, 'the empty one of before')
	await drafts.begin('')
	await page(photo(d.id, { me: null, who: 'out', back: true }))
	expect(shown()).toContain('Log in first.')
	expect(box.fields).toEqual([])
	await leavePage()
	sessionStorage.setItem(`rsc:here:share:draft:${d.id}`, 'the empty one of before')
	await drafts.begin('u1')
	await page(photo(d.id))
	expect([fields().content, fields().kept.pictures]).toEqual(['At the lake', [picture]])
	expect(shown()).toContain('1 picture could not be read.')
	expect(shown()).toContain('This was shared to RSC.')
	fields().content = 'At the lake, late'
	await settle()
	await leavePage()
	await page(photo(d.id))
	expect([fields().content, fields().kept.pictures]).toEqual(['At the lake, late', [picture]])
	expect([went, drafts.list.map((x) => [x.id, x.member])]).toEqual([[], [[d.id, 'u1']]])
})

test('the page /new, shared photos that wait: they go on waiting, and what is written instead outlives a reload', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'sent off', state: 'waiting' }, [picture])
	for (let i = 0; i < 2; i++) {
		await page(photo(d.id))
		expect([fields().content, fields().kept.pictures, drafts.waits(d.id)]).toEqual(['', [], true])
		expect(shown()).not.toContain('This was shared to RSC.')
		if (i) fields().content = 'another'
		await settle()
		await leavePage()
	}
	await page(photo(d.id))
	expect([fields().content, drafts.waits(d.id), drafts.list.length]).toEqual(['another', true, 2])
})

const isOpen = () => !!body.find((e) => e.nodeName === 'dialog' && (e as Any).open)
const askFor = async (ask: NonNullable<typeof composer.ask>) => { composer.ask = ask; await settle() }
test('New, shared photos from an address: they are there, and what was being written stays in Drafts', async () => {
	const d = newDraft('', { type: 'photo', shared: true, content: 'At the lake', why: '1 picture could not be read.' })
	await box.store.put(d, [picture])
	await drafts.begin('u1')
	await theWindow()
	fields().content = 'half a note'
	fields().pictured([{ ...picture, name: 'mine.jpg' }]) // saved only a moment later
	await askFor({ draft: d.id })
	expect([isOpen(), fields().type, fields().content, fields().kept.pictures]).toEqual([true, 'photo', 'At the lake', [picture]])
	expect(shown()).toContain('1 picture could not be read.')
	expect(shown()).toContain('This was shared to RSC.')
	const mine = drafts.list.find((x) => x.content === 'half a note')!
	expect((await box.store.change(mine.id, (x, all) => { expect(all.map((p) => p.name)).toEqual(['mine.jpg']); return x! }))!.state).toBe('open')
	fields().content = 'At the lake, late'
	await settle()
	expect(shown()).not.toContain('This was shared to RSC.')
	expect([went, drafts.list.length, drafts.list.find((x) => x.id === d.id)?.content]).toEqual([[], 2, 'At the lake, late'])
})

test('New, shared photos that wait or are gone: it is empty, and they go on waiting', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'sent off', state: 'waiting' }, [picture])
	await theWindow()
	for (const id of [d.id, crypto.randomUUID()]) {
		await askFor({ draft: id })
		expect([isOpen(), fields().content, fields().kept.pictures, drafts.waits(d.id)]).toEqual([true, '', [], true])
		expect(shown()).not.toMatch(/shared to RSC|went out/)
	}
})

test('New, shared photos while the device keeps nothing: one question, and No leaves the window as it is', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'At the lake' }, [picture])
	await theWindow()
	const { change } = box.store, asked = vi.fn(() => false)
	vi.stubGlobal('confirm', asked)
	box.store.change = async () => { throw new Error('full') }
	fields().content = 'only here'
	await settle()
	await askFor({ draft: d.id })
	box.store.change = change
	expect([fields().content, asked.mock.calls.length]).toEqual(['only here', 1])
})

test('New, shared photos while another draft is on its way: they come after it', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'At the lake' }, [picture])
	const other = await put({ content: 'on its way', state: 'waiting' })
	await theWindow()
	let free!: () => void
	const lock = new Promise<void>((r) => (free = r))
	vi.stubGlobal('navigator', { locks: { request: async (_: string, work: () => unknown) => (await lock, work()) } })
	const removing = drafts.remove(other.id)
	await settle()
	expect(drafts.busy).toBe(true)
	await askFor({ draft: d.id })
	expect([isOpen(), fields().content]).toEqual([true, ''])
	free()
	await removing
	await settle()
	expect(fields().content).toBe('At the lake')
})

test('New, shared photos while a picture is still being made smaller: they come after it', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'At the lake' }, [picture])
	await theWindow()
	const { find } = drafts, asked = vi.spyOn(drafts, 'find').mockImplementationOnce((id) => { fields().working = 1; return find(id) }) // pasted just now
	await askFor({ draft: d.id })
	expect([isOpen(), fields().content, shown().includes('One moment'), asked.mock.calls.length]).toEqual([true, '', false, 1])
	fields().working = 0
	await settle()
	expect([fields().content, fields().kept.pictures, composer.ask, asked.mock.calls.length]).toEqual(['At the lake', [picture], null, 2])
	asked.mockRestore()
})

test('New, shared photos while nobody knows who it is: they come as soon as somebody does', async () => {
	const d = newDraft('', { type: 'photo', shared: true, content: 'At the lake' })
	await box.store.put(d, [picture])
	await drafts.begin(null)
	const props = await theWindow({ me: null, unknown: true })
	await askFor({ draft: d.id })
	expect([isOpen(), shown().includes('cannot tell who you are'), shown().includes('shared to RSC')]).toEqual([true, true, false])
	await drafts.begin('u1')
	Object.assign(props, { me: ME, unknown: false })
	await settle()
	expect([fields().content, fields().kept.pictures, composer.ask]).toEqual(['At the lake', [picture], null])
})

test('New, shared photos that were refused: with the reason, and where it leads', async () => {
	const d = await put({ type: 'photo', shared: true, content: 'At the lake', state: 'refused', why: 'You posted that already.', link: '/post/z' }, [picture])
	await theWindow()
	await askFor({ draft: d.id })
	expect(fields().content).toBe('At the lake')
	expect(shown()).toContain('You posted that already. Look at it')
	expect(body.find((e) => e.getAttribute('href') === '/post/z')).toBeTruthy()
})

test('New, a share that did not arrive, or not whole: it says so, until something else is opened', async () => {
	await theWindow()
	await askFor({ type: 'note', text: 'Lake', lost: true, cut: true })
	expect(fields().content).toBe('Lake')
	for (const s of [LOST, CUT, 'This text was shared to RSC.']) expect(shown()).toContain(s)
	await askFor({ type: 'note', text: 'Tea' })
	for (const s of [LOST, CUT]) expect(shown()).not.toContain(s)
})
