import { isWeb } from './link.ts'

const FAR = 5000 // characters of a text that are looked at

// The first web address in what somebody shares or pastes. Apps put it anywhere, with words around it.
export function addressIn(...parts: (string | null | undefined)[]): string | null {
	for (const part of parts) {
		const whole = (part ?? '').trim()
		if (/^https?:/i.test(whole) && !/\s/.test(whole) && isWeb(whole)) return whole // nothing around it: its last letter is its own
		for (const { 0: found, index } of whole.slice(0, FAR).matchAll(/https?:\/\/[^\s<>"“”、。，「」]+/gi)) {
			if (whole.length > FAR && index + found.length === FAR) break // it may go on
			let at = found
			// Punctuation of the sentence, and brackets that were opened before the address.
			let over = at.split(')').length - at.split('(').length
			while (/[.,;:!?'’\]}*»›…]$/.test(at) || (over > 0 && at.endsWith(')'))) {
				if (at.endsWith(')')) over--
				at = at.slice(0, -1)
			}
			if (isWeb(at)) return at
		}
	}
	return null
}

// What the button Paste found. An iPhone asks once more before it gives the clipboard.
export async function pasted(read: () => Promise<string>): Promise<{ address: string } | { problem: string }> {
	try {
		const address = addressIn(await read())
		return address ? { address } : { problem: 'There is no web address in what you copied.' }
	} catch {
		return { problem: 'Your browser did not allow it. Hold your finger on the field and paste there.' }
	}
}
