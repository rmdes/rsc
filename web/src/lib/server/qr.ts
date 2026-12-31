// A QR code (ISO/IEC 18004) of a short text, as one SVG path: bytes, level L, versions 1 to 5, always mask 0.
// Null: too long for that, 106 bytes. The dark squares are 1 by 1, and a border of 4 belongs around them.
const SIZES = [[19, 7], [34, 10], [55, 15], [80, 20], [108, 26]] // bytes of data and of correction

// Multiplication in the field of 256 that the correction counts in.
function times(a: number, b: number): number {
	let z = 0
	for (let i = 7; i >= 0; i--) z = (z << 1) ^ ((z >>> 7) * 0x11d) ^ (((b >>> i) & 1) * a)
	return z
}

function correction(data: number[], length: number): number[] {
	const by = Array.from({ length }, (_, i) => Number(i === length - 1))
	for (let i = 0, root = 1; i < length; i++, root = times(root, 2)) for (let j = 0; j < length; j++) by[j] = times(by[j], root) ^ (by[j + 1] ?? 0)
	const rest: number[] = new Array(length).fill(0)
	for (const b of data) {
		const factor = b ^ rest.shift()!
		rest.push(0)
		by.forEach((x, i) => (rest[i] ^= times(x, factor)))
	}
	return rest
}

export function qr(text: string): { size: number; path: string } | null {
	const bytes = [...new TextEncoder().encode(text)]
	const version = SIZES.findIndex(([room]) => bytes.length <= room - 2) + 1
	if (!version) return null
	const [room, extra] = SIZES[version - 1], size = 17 + 4 * version

	// Mode 4 (bytes), the length, the text, an end of four zeros, then the two filling bytes in turn.
	const bits = [4, ...[bytes.length, ...bytes].flatMap((b) => [b >> 4, b & 15]), 0]
	const data = Array.from({ length: room }, (_, i) => (i < bytes.length + 2 ? bits[2 * i] * 16 + bits[2 * i + 1] : (i - bytes.length) % 2 ? 0x11 : 0xec))
	const all = [...data, ...correction(data, extra)]

	const dark = Array.from({ length: size }, () => new Array<boolean | undefined>(size).fill(undefined))
	const set = (x: number, y: number, on: boolean) => { if (dark[y]?.[x] === undefined && x >= 0 && y >= 0 && x < size && y < size) dark[y][x] = on }
	for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
		for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, [0, 1, 3].includes(Math.max(Math.abs(dx), Math.abs(dy))))
	if (version > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(size - 7 + dx, size - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
	for (let i = 8; i < size - 8; i++) [set(i, 6, i % 2 === 0), set(6, i, i % 2 === 0)]
	// Level L with mask 0, with its own correction: the standard's table gives 111011111000100.
	const format = 0b111011111000100, bit = (i: number) => ((format >> i) & 1) === 1
	for (let i = 0; i < 15; i++) {
		if (i < 8) set(8, i < 6 ? i : i + 1, bit(i))
		else set(i === 8 ? 7 : 14 - i, 8, bit(i))
		if (i < 8) set(size - 1 - i, 8, bit(i))
		else set(8, size - 15 + i, bit(i))
	}
	set(8, size - 8, true)

	// The bits go up and down in pairs of columns from the right, around what is set already.
	let nth = 0
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5
		for (let i = 0; i < size; i++) {
			const y = ((right + 1) & 2) === 0 ? size - 1 - i : i
			for (const x of [right, right - 1]) {
				if (dark[y][x] !== undefined) continue
				const on = ((all[nth >> 3] ?? 0) >> (7 - (nth & 7))) & 1
				nth++
				dark[y][x] = (on === 1) !== ((x + y) % 2 === 0)
			}
		}
	}
	return { size, path: dark.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') }
}
