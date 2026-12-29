// Feed content is stored verbatim (HTML included) per the Textcasting
// pass-through; the timeline displays it as plain text. Strip-for-display,
// isomorphic (no DOM), no sanitizer dep — the output is still rendered
// escaped by Svelte, so this is presentation, not a security boundary.
// ponytail: rich rendering needs a real sanitizer; add one when the UI
// decides to show markup instead of text.

const NAMED: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	hellip: '…',
	mdash: '—',
	ndash: '–'
}

// Feed content can name a code point that does not exist; fromCodePoint would throw.
const codePoint = (n: number): string => (n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd')

// These sit inside a word or against punctuation; every other tag separates words.
const INLINE = /^<\/?(?:a|b|i|em|strong|code|span|del)[\s/>]/i

// Character codes to characters, nothing else: for text that is not HTML, such as titles.
export function decodeEntities(text: string): string {
	return text
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => codePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec) => codePoint(Number(dec)))
		.replace(/&([a-z]+);/g, (m, name: string) => NAMED[name] ?? m)
}

export function plaintext(html: string): string {
	return decodeEntities(html.replace(/<[^<>]*>/g, (tag) => (INLINE.test(tag) ? '' : ' '))) // stops at the next '<': no rescans of an unclosed one
		.replace(/\s+/g, ' ')
		.trim()
}
