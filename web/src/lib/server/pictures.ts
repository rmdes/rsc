import { errorMessage } from '#lib/api.ts'
import { base } from './session.ts'

// What PictureFields.svelte sends: `pictures`, a mark that the form has these fields, and for
// each place n either p<n>.id (a picture the post has) or p<n>.file, with p<n>.alt.
// Uploads the new ones and gives the whole list, in order. Undefined: a form without the fields.
export async function sendPictures(f: typeof fetch, form: FormData): Promise<{ id: string; alt: string }[] | undefined> {
	if (!form.has('pictures')) return undefined
	const list: { id: string; alt: string }[] = []
	for (let n = 0; n < 20; n++) {
		if (form.has(`p${n}.remove`)) continue
		const alt = String(form.get(`p${n}.alt`) ?? '')
		const id = form.get(`p${n}.id`)
		const file = form.get(`p${n}.file`)
		if (typeof id === 'string') list.push({ id, alt })
		else if (file instanceof File && file.size > 0) {
			const res = await f(`${base()}/me/pictures`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() })
			if (!res.ok) throw Object.assign(new Error(`${file.name || 'Picture'}: ${await errorMessage(res, `not taken (${res.status})`)}`), { status: res.status, picture: true })
			list.push({ id: ((await res.json()) as { id: string }).id, alt })
		}
	}
	return list
}
