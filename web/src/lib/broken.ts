// Calls back when a picture does not load, also when that was before the scripts started. A pixel that only
// counts readers is no picture either.
export const broken = (gone: () => void) => (img: HTMLImageElement) => {
	const look = () => { if (img.naturalWidth <= 2) gone() }
	if (img.complete) look()
	img.addEventListener('load', look)
	img.addEventListener('error', gone)
	return () => {
		img.removeEventListener('load', look)
		img.removeEventListener('error', gone)
	}
}
