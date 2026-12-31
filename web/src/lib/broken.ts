// Calls back when a picture does not load, also when that was before the scripts started.
export const broken = (gone: () => void) => (img: HTMLImageElement) => {
	if (img.complete && img.naturalWidth === 0) gone()
	img.addEventListener('error', gone)
	return () => img.removeEventListener('error', gone)
}
