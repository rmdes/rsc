// Makes a photo smaller, in a page (shrink.ts) or in the service worker, which has no document. null: the browser cannot read it.
const LONGEST = 1600
export interface Ink { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void; drawImage(picture: ImageBitmap, x: number, y: number, w: number, h: number): void }
export type Draw = (width: number, height: number, paint: (ink: Ink) => void) => Promise<Blob | null> // as JPEG

export async function smaller(file: File, draw: Draw): Promise<File | null> {
	let picture: ImageBitmap | undefined
	try {
		const p = (picture = await createImageBitmap(file, { imageOrientation: 'from-image' }))
		const scale = Math.min(1, LONGEST / Math.max(p.width, p.height))
		if (scale === 1 && file.size < 1_000_000) return file
		const width = Math.round(p.width * scale), height = Math.round(p.height * scale)
		const jpeg = await draw(width, height, (ink) => {
			ink.fillStyle = 'white' // behind a transparent PNG
			ink.fillRect(0, 0, width, height)
			ink.drawImage(p, 0, 0, width, height)
		})
		return jpeg && new File([jpeg], file.name, { type: 'image/jpeg' })
	} catch {
		return null
	} finally {
		picture?.close() // a phone has no room for several
	}
}
