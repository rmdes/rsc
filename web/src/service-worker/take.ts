import { newDraft, type DraftPicture, type DraftStore } from '#lib/drafts.ts'
import { lostAt, noteAt, shareIn } from '#lib/share.ts'
import { within } from './rules.ts'

// What an app shares (spec 2027-01-02-share-photos). Photos become a draft, which nobody owns until a page opens. The
// answer is where to go on. Nothing is posted.
const MOST = 11 // a site allows at most 10 in one post; with one more PictureFields says that there were too many

export async function take(form: FormData, { store, smaller }: { store: Pick<DraftStore, 'put' | 'all'>; smaller: (file: File) => Promise<File | null> }): Promise<string> {
	const of = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v.replaceAll('\r\n', '\n').trim() : '' }
	const text = of('text'), url = of('url')
	const files = form.getAll('pictures').filter((f): f is File => typeof f !== 'string' && f.size > 0)
	if (!files.length) {
		const shared = shareIn(new URLSearchParams({ title: of('title'), text, url }))
		return !shared ? lostAt() : 'text' in shared ? noteAt(shared.text) : `/share?url=${encodeURIComponent(shared.to)}`
	}
	const words = [text, text.includes(url) ? '' : url].filter(Boolean).join('\n') // no title: galleries put the name of the file there
	// The next page that opens gives them to somebody. So many without one are of a site that fills the device.
	if ((await store.all().catch(() => [])).filter((d) => d.shared && !d.member).length >= 20) return lostAt(words)
	const pictures: DraftPicture[] = []
	let unread = 0
	for (const f of files) {
		if (pictures.length === MOST) break
		const file = await smaller(f)
		if (file) pictures.push({ file, name: file.name, alt: '' })
		else unread++
	}
	const why = unread ? `${unread} picture${unread > 1 ? 's' : ''} could not be read.` : undefined
	const draft = newDraft('', { type: 'photo', shared: true, content: words, why })
	const kept = pictures.length > 0 && (await within(store.put(draft, pictures).then(() => true), 30_000))
	return kept ? `/share?draft=${draft.id}` : lostAt(words)
}
