import { afterEach, expect, test, vi } from 'vitest'
import { smaller } from './smaller.ts'

afterEach(() => vi.unstubAllGlobals())
const size = (width: number, height: number) => { const close = vi.fn(); vi.stubGlobal('createImageBitmap', async () => ({ width, height, close })); return close }
const draw = vi.fn(async (_w: number, _h: number, paint: (ink: never) => void) => { paint({ fillRect() {}, drawImage() {} } as never); return new Blob(['small'], { type: 'image/jpeg' }) })

test('a large photo is drawn at 1600, its memory given back', async () => {
	const close = size(4000, 3000), out = await smaller(new File(['x'.repeat(20)], 'a.png', { type: 'image/png' }), draw)
	expect(draw).toHaveBeenLastCalledWith(1600, 1200, expect.any(Function))
	expect([out!.name, out!.type, out!.size]).toEqual(['a.png', 'image/jpeg', 5])
	expect(close).toHaveBeenCalledOnce()
})
test('a small one stays as it is, and one that cannot be read or drawn is null', async () => {
	const close = size(800, 600), f = new File(['x'], 'a.gif', { type: 'image/gif' })
	expect(await smaller(f, draw)).toBe(f)
	expect(close).toHaveBeenCalledOnce()
	draw.mockClear()
	expect((await smaller(new File(['x'.repeat(1_000_000)], 'b.png', { type: 'image/png' }), draw))!.size).toBe(5) // small, but heavy
	expect(draw).toHaveBeenCalledWith(800, 600, expect.any(Function))
	size(4000, 3000)
	expect(await smaller(f, async () => null)).toBeNull()
	vi.stubGlobal('createImageBitmap', async () => { throw new DOMException('no', 'InvalidStateError') })
	expect(await smaller(f, draw)).toBeNull()
})
