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
