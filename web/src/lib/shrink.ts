// Makes a photo smaller before it is sent: quicker on a phone, and four fit in one form. Core
// checks and draws it anew all the same. Whatever the browser cannot do leaves the file as it is.
const LONGEST = 1600
export async function shrink(file: File): Promise<File> {
	try {
		const picture = await createImageBitmap(file, { imageOrientation: 'from-image' })
		const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height))
		if (scale === 1 && file.size < 1_000_000) return file
		const canvas = document.createElement('canvas')
		canvas.width = Math.round(picture.width * scale)
		canvas.height = Math.round(picture.height * scale)
		const ink = canvas.getContext('2d')!
		ink.fillStyle = 'white' // behind a transparent PNG
		ink.fillRect(0, 0, canvas.width, canvas.height)
		ink.drawImage(picture, 0, 0, canvas.width, canvas.height)
		const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.9))
		return jpeg ? new File([jpeg], file.name, { type: 'image/jpeg' }) : file
	} catch {
		return file
	}
}
