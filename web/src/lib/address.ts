import { isWeb } from './link.ts'

// The first web address in what somebody shares or pastes. Apps put it anywhere, with words around it.
export function addressIn(...parts: (string | null | undefined)[]): string | null {
	for (const part of parts) {
		const whole = (part ?? '').trim()
		if (/^https?:/i.test(whole) && !/\s/.test(whole) && isWeb(whole)) return whole // nothing around it: its last letter is its own
		for (const [found] of whole.matchAll(/https?:\/\/[^\s<>"“”]+/gi)) {
			let at = found
			// Punctuation of the sentence, and a bracket that was opened before the address.
			while (/[.,;:!?'’]$/.test(at) || (at.endsWith(')') && !at.includes('('))) at = at.slice(0, -1)
			if (isWeb(at)) return at
		}
	}
	return null
}
