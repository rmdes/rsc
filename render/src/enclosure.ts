// What an attachment is, for web's page and core's choice of a link card alike. The feed's
// type decides; without a usable one, the ending of the address.
export function kindOf(mime: string | null, url: string): 'audio' | 'video' | 'image' | 'file' {
	const m = mime ?? ''
	if (m.startsWith('audio/')) return 'audio'
	if (m.startsWith('video/')) return 'video'
	if (m.startsWith('image/')) return 'image'
	if (/\.(mp3|m4a|ogg|oga|opus|wav)(\?|$)/i.test(url)) return 'audio'
	if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) return 'video'
	if (/\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(url)) return 'image'
	return 'file'
}
