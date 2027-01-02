import { smaller, type Draw } from './smaller.ts'

// Makes a photo smaller before it is sent: quicker on a phone, and four fit in one form. Core
// checks and draws it anew all the same. Whatever the browser cannot do leaves the file as it is.
const draw: Draw = async (width, height, paint) => {
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height
	paint(canvas.getContext('2d')!)
	return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9))
}
export const shrink = async (file: File): Promise<File> => (await smaller(file, draw)) ?? file
