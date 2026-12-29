// What may stand before `@` is NAME's rule in render/src/mentions.ts; a test compares the two
// (importing it would bring the whole renderer into the browser). Behind it any letter
// counts, not only those of a handle: people are found by name too.
const TOKEN = /(?<![\p{L}\p{M}\p{N}@./\\^!-])@(?=-*[\p{L}\p{N}])([\p{L}\p{M}\p{N}-]{1,64})$/u

// The name being typed: `@` and what stands between it and the caret.
export function tokenAt(text: string, caret: number): { start: number; q: string } | null {
	const from = Math.max(0, caret - 67) // 64, the `@` and one character before it
	const found = TOKEN.exec(text.slice(from, caret))
	return found && { start: from + found.index, q: found[1] }
}

// Where the text goes on once a person is picked: behind the caret, or behind the whole
// name if just that stands there already; and behind one space, as what is inserted has one.
export function nameEnd(text: string, start: number, caret: number, handle: string): number {
	const whole = start + 1 + handle.length
	const there = text.slice(start + 1, whole).toLowerCase() === handle && !/^[\p{L}\p{M}\p{N}-]/u.test(text.slice(whole, whole + 2))
	const end = there ? Math.max(caret, whole) : caret
	return text[end] === ' ' ? end + 1 : end
}
