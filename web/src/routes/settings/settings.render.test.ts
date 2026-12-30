import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import Page from './+page.svelte'

const user = { id: 'u1', handle: 'ann', displayName: 'Ann Example', kind: 'local' }
const profile = { bio: 'Line one\nLine two', role: 'Baker', pronouns: 'she/her', place: 'Ghent', links: [{ url: 'https://ann.example/', verified: true }, { url: 'https://xn--bcher-kva.example/ann?a=1', verified: false }], avatar: 'v1' }
const data = { me: { user, isAnonymous: false }, profile, picture: 'data:image/jpeg;base64,SAVED', origin: 'https://rsc.test', saved: false }
const html = (over: object = {}, form: unknown = null) => render(Page, { props: { data: { ...data, ...over }, form } } as never).body
const tag = (body: string, id: string) => body.match(new RegExp(`<(?:input|textarea)[^>]*id="settings-${id}"[^>]*>`))?.[0] ?? ''
const values = { displayName: 'T name', bio: 'T bio', role: 'T role', pronouns: 'T pro', place: 'T place', links: 'https://t.example/', pictureUrl: 'https://t.example/p.jpg', removePicture: true, website: '', tried: '', importedPicture: '' }

test('the saved profile fills the form, and every field has its label', () => {
	const body = html()
	for (const id of ['website', 'displayName', 'bio', 'role', 'pronouns', 'place', 'links', 'pictureUrl', 'removePicture', 'handle']) {
		expect(tag(body, id), id).not.toBe('')
		expect(body, id).toContain(`for="settings-${id}"`)
	}
	expect(tag(body, 'displayName')).toContain('value="Ann Example"')
	expect(body).toContain('>Line one\nLine two</textarea>')
	expect(body).toContain('>https://ann.example/\nhttps://xn--bcher-kva.example/ann?a=1</textarea>')
	expect(tag(body, 'pictureUrl')).toMatch(/value=""|^(?!.*value=)/)
	expect(body).toContain('src="data:image/jpeg;base64,SAVED"')
	expect(body.indexOf('Import from my website')).toBeLessThan(body.indexOf('for="settings-bio"'))
	expect(body.indexOf('for="settings-bio"')).toBeLessThan(body.indexOf('for="settings-handle"'))
})

test('only a verified link carries the mark, and the tag to copy is spelled out', () => {
	const list = html().match(/<ul class="links[\s\S]*?<\/ul>/)![0]
	const [first, second] = list.split('</li>')
	expect(first).toContain('ann.example')
	expect(first).toContain('verified')
	expect(second).toContain('xn--bcher-kva.example/ann')
	expect(first).not.toContain('not verified')
	expect(second).toContain('not verified')
	expect(html()).toContain('&lt;a rel="me" href="https://rsc.test/u/ann">')
})

test('without a picture: the letter, and nothing to remove', () => {
	const body = html({ picture: null })
	expect(body).not.toContain('<img')
	expect(tag(body, 'removePicture')).toBe('')
})

test('Enter goes to the first button, which decides between import and save', () => {
	expect(html().match(/<button[^>]*>/)![0]).toContain('formaction="?/enter"')
})

test('the form carries the last import, for Enter and for the next import', () => {
	const body = html({}, { error: 'no', field: 'website', values: { ...values, website: 'ann.example', tried: 'ann.example', importedPicture: 'https://t.example/p.jpg' } })
	expect(tag(body, 'website')).toContain('value="ann.example"')
	expect(body).toMatch(/<input type="hidden" name="tried" value="ann.example"/)
	expect(body).toMatch(/<input type="hidden" name="importedPicture" value="https:\/\/t.example\/p.jpg"/)
})

test('a ticked "Remove picture" stays when the picture could not be loaded', () => {
	expect(tag(html({ profile: null, picture: null }, { error: 'x', values }), 'removePicture')).toContain('checked')
})

test('an address without a preview says that it replaces the picture shown', () => {
	const note = 'Not shown yet'
	const typed = { ...values, removePicture: false }
	expect(html({}, { error: 'x', values: typed })).toContain(note)
	expect(html({}, { values: typed, draft: { from: 'a', found: 'card', preview: null } })).toContain(note)
	expect(html({}, { values: typed, draft: { from: 'a', found: 'card', preview: 'data:image/jpeg;base64,D' } })).not.toContain(note)
	expect(html()).not.toContain(note)
})

test('a draft fills the form, shows its picture, and says nothing is saved', () => {
	const form = { values: { ...values, removePicture: false }, draft: { from: 'ann.example', found: 'card', preview: 'data:image/jpeg;base64,DRAFT' } }
	const body = html({}, form)
	expect(body).toContain('From ann.example. Nothing is saved yet.')
	expect(body).toContain('src="data:image/jpeg;base64,DRAFT"')
	expect(tag(body, 'role')).toContain('value="T role"')
	expect(tag(body, 'pictureUrl')).toContain('value="https://t.example/p.jpg"')
	expect(tag(body, 'website')).not.toContain('ann.example')
	expect(html({}, { ...form, draft: { ...form.draft, found: 'links' } })).toContain('No h-card on that page, but these links')
})

test('an error stands next to its field and keeps what was typed, even when core cannot be read', () => {
	const form = { error: 'bio too long', field: 'bio', values }
	for (const over of [{}, { me: null, profile: null, picture: null }]) {
		const body = html(over, form)
		expect(tag(body, 'bio')).toMatch(/aria-invalid="true"/)
		expect(tag(body, 'bio')).toContain('settings-bio-error')
		expect(body).toMatch(/id="settings-bio-error"[^>]*>bio too long/)
		expect(body).toContain('role="alert"')
		expect(body).toContain('>T bio</textarea>')
		expect(tag(body, 'role')).not.toContain('aria-invalid')
	}
	expect(tag(html({}, form), 'removePicture')).toContain('checked')
})

test('a guest gets the name form of before, and no profile', () => {
	const body = html({ me: { user, isAnonymous: true }, profile: null, picture: null })
	expect(tag(body, 'handle')).toContain('value="ann"')
	expect(tag(body, 'displayName')).toContain('value="Ann Example"')
	expect(body).not.toContain('settings-bio')
	expect(body).not.toContain('?/import')
})

test('core down: the page says so and offers no empty form', () => {
	const body = html({ profile: null, picture: null })
	expect(body).toContain('Your profile could not be loaded')
	expect(tag(body, 'bio')).toBe('')
})

test('hostile text from a page stays text', () => {
	const bad = '"></textarea><script>alert(1)</script><img src=x onerror=alert(1)>'
	const body = html({ profile: { ...profile, links: [{ url: 'https://ann.example/"><script>alert(1)</script>', verified: false }] } }, { values: { displayName: bad, bio: bad, role: bad, pronouns: bad, place: bad, links: bad, pictureUrl: bad, removePicture: false }, draft: { from: bad, found: 'card', preview: null } })
	expect(body).not.toContain('<script>')
	expect(body).not.toContain('<img src=x')
})

test('says that a ticked "Remove picture" wins over the address', () => {
	const hint = (form: unknown) => /id="settings-pictureUrl-hint">([^]*?)<\/p>/.exec(html({}, form))?.[1];
	expect(hint({ error: 'no', values })).toContain('Saving removes your picture');
	expect(hint({ error: 'no', values: { ...values, removePicture: false } })).not.toContain('Saving removes');
});

test('members choose whether link cards are shown, in a form of its own; guests are not asked', () => {
	const form = (me: object) => html({ me: { user, isAnonymous: false, ...me } }).match(/<form[^>]*action="\?\/linkCards"[\s\S]*?<\/form>/)?.[0] ?? ''
	expect(form({ linkCards: true })).toMatch(/<input [^>]*name="linkCards"[^>]*checked/)
	expect(form({})).toContain('checked')
	expect(form({ linkCards: false })).toContain('name="linkCards"')
	expect(form({ linkCards: false })).not.toContain('checked')
	expect(form({})).toContain('<input type="hidden" name="switches" value="1"')
	expect(form({})).toContain('Picture and first words of the pages that posts link to.')
	expect(form({ isAnonymous: true })).toBe('')
	expect(html({ saved: true, savedCards: true })).toContain('Link cards saved.')
	expect(html({ saved: true, savedCards: true })).not.toContain('Profile saved.')
})
