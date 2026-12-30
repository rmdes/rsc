import { test, expect, vi, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { render } from 'takumi-js'
import { container, image } from 'takumi-js/helpers'
import { drawCard, isPlain, isReadable, squarePicture } from '../src/cards/draw.ts'

const photo = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))

// Takumi downloads emoji and images unless told not to: any request is a failure.
const network = vi.fn(async () => { throw new Error('no network') })
beforeAll(() => { vi.stubGlobal('fetch', network) })
afterAll(() => { vi.unstubAllGlobals() })

// Width and height from a JPEG's start-of-frame marker.
function jpegSize(b: Buffer): [number, number] {
  let i = 2
  while (i < b.length) {
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]
    i += 2 + b.readUInt16BE(i + 2)
  }
  throw new Error('not a JPEG')
}

test.each([
  ['plain', { name: 'Ann', body: 'Hello', site: 'RSC' }, null],
  ['emoji and markup', { name: '<b>Ann</b> 🌊', body: 'RSS is back 🎉 ❤️ </span> & "more"', site: 'RSC' }, null],
  ['very long', { name: 'n'.repeat(200), body: 'a'.repeat(300), site: 's'.repeat(40) }, photo],
  ['empty name', { name: '', body: 'x', site: 'RSC' }, null],
] as const)('draws a 1200×630 JPEG without the network: %s', async (_n, content, picture) => {
  const jpeg = await drawCard(content, picture)
  expect(jpegSize(jpeg)).toEqual([1200, 630])
  expect(jpeg.length).toBeLessThan(300_000)
  expect(network).not.toHaveBeenCalled()
})

test('the picture itself is drawn on the card', async () => {
  const content = { name: 'Ann', body: 'Hello', site: 'RSC' }
  expect((await drawCard(content, flatPng(500, 700, 40))).equals(await drawCard(content, flatPng(500, 700, 200)))).toBe(false)
})

// The colour of one pixel of a finished JPEG.
async function pixel(jpeg: Buffer, x: number, y: number): Promise<number[]> {
  const [width, height] = jpegSize(jpeg)
  const raw = await render(image({ src: 'card', width, height }), { width, height, format: 'raw', emoji: false, images: [{ src: 'card', data: jpeg }] })
  return [...raw.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]
}

test('a PNG is shown whole on white, a photo fills its side', async () => {
  const content = { name: 'Ann', body: 'Hello', site: 'RSC' }
  const comic = await drawCard(content, flatPng(800, 400, 0)) // wide and black
  for (const [x, y] of [[1190, 10], [1190, 620], [660, 315], [1190, 315]]) expect(Math.min(...await pixel(comic, x, y)), `${x},${y}`).toBeGreaterThan(245)
  for (const [x, y] of [[690, 315], [1150, 315]]) expect(Math.max(...await pixel(comic, x, y)), `${x},${y}`).toBeLessThan(12)
  const filled = await drawCard(content, photo)
  for (const [x, y] of [[1190, 10], [1190, 620]]) expect(Math.min(...await pixel(filled, x, y)), `${x},${y}`).toBeLessThan(235)
})

test('isReadable tells a picture from anything else', async () => {
  expect(await isReadable(photo)).toBe(true)
  expect(await isReadable(Buffer.from('<html>nope</html>'))).toBe(false)
  expect(await isReadable(Buffer.concat([photo.subarray(0, 4), Buffer.alloc(9000)]))).toBe(false)
})

// A one-colour PNG: tiny as a file, large in memory.
function flatPng(width: number, height: number, grey = 0): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8 // 8-bit grey
  const rows = Buffer.alloc((width + 1) * height, grey)
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0 // each row starts with its filter type
  const pixels = deflateSync(rows)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

test('isReadable refuses a small file that unpacks to a huge picture', async () => {
  expect(await isReadable(flatPng(1000, 1000))).toBe(true)
  expect(await isReadable(flatPng(5000, 5000))).toBe(false)
})

test('isReadable refuses an SVG, which can hide a huge picture behind a small size', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#c00"/></svg>'
  expect(await isReadable(Buffer.from(svg))).toBe(false)
})

test('isReadable says no to a cut-off picture instead of throwing', async () => {
  const png = flatPng(1000, 1000)
  expect(await isReadable(png.subarray(0, png.length / 2))).toBe(false)
})

// A JPEG with a grid of plain colours, each cell `cell` pixels wide and high.
async function gridJpeg(rows: string[][], cell: number): Promise<Buffer> {
  const width = rows[0].length * cell, height = rows.length * cell
  const row = (colours: string[]) => container({ style: { display: 'flex' }, children: colours.map((backgroundColor) => container({ style: { width: cell, height: cell, backgroundColor } })) })
  return Buffer.from(await render(container({ style: { width, height, display: 'flex', flexDirection: 'column' }, children: rows.map(row) }), { width, height, format: 'jpeg', quality: 95, emoji: false }))
}

// A camera's note (EXIF, in an APP1 part) with one entry: the orientation.
function exif(value: number, { little = false, type = 3, count = 1, entries = 1, start = 8 } = {}): Buffer {
  const tiff = Buffer.alloc(26)
  const u16 = (v: number, at: number) => little ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at)
  const u32 = (v: number, at: number) => little ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at)
  tiff.write(little ? 'II' : 'MM', 'latin1'); u16(42, 2); u32(start, 4)
  u16(entries, 8); u16(0x0112, 10); u16(type, 12); u32(count, 14); u16(value, 18)
  return part(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]))
}
function part(marker: number, data: Buffer, length = data.length + 2): Buffer {
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 255]), data])
}
const withParts = (jpeg: Buffer, ...parts: Buffer[]): Buffer => Buffer.concat([jpeg.subarray(0, 2), ...parts, jpeg.subarray(2)])

const COLOURS: Record<string, string> = { R: '#ff0000', G: '#00ff00', B: '#0000ff', W: '#ffffff' }
const letter = ([r, g, b]: number[]): string => (r > 200 && g > 200 && b > 200 ? 'W' : r > 200 && g < 90 && b < 90 ? 'R' : g > 200 && r < 90 && b < 90 ? 'G' : b > 200 && r < 90 && g < 90 ? 'B' : '?')
// The four corners of an area, as letters: top left, top right, bottom left, bottom right.
async function corners(jpeg: Buffer, left: number, width: number, height: number): Promise<string> {
  let out = ''
  for (const y of [6, height - 7]) for (const x of [left + 6, left + width - 7]) out += letter(await pixel(jpeg, x, y))
  return out
}
const quarters = () => gridJpeg([[COLOURS.R, COLOURS.G], [COLOURS.B, COLOURS.W]], 60)
const content = { name: 'Ann', body: 'Hello', site: 'RSC' }

test.each([[1, 'RGBW'], [2, 'GRWB'], [3, 'WBGR'], [4, 'BWRG'], [5, 'RBGW'], [6, 'BRWG'], [7, 'WGBR'], [8, 'GWRB']])('a photo with orientation %i comes out upright', async (n, upright) => {
  for (const little of [false, true]) {
    const turned = withParts(await quarters(), exif(n, { little }))
    expect(await corners(await squarePicture(turned), 0, 256, 256)).toBe(upright)
    expect(await corners(await drawCard(content, turned), 770, 430, 630)).toBe(upright)
  }
})

test('the orientation is found behind other parts', async () => {
  const jpeg = withParts(await quarters(), part(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x/>')), part(0xe2, Buffer.alloc(3000)), exif(6))
  expect(await corners(await squarePicture(jpeg), 0, 256, 256)).toBe('BRWG')
})

test.each<[string, Buffer[]]>([
  ['0', [exif(0)]],
  ['9', [exif(9)]],
  ['of the wrong type', [exif(6, { type: 4 })]],
  ['with the wrong count', [exif(6, { count: 0xffffffff })]],
  ['behind an offset outside the file', [exif(6, { start: 0xfffffff0 })]],
  ['behind an offset at the very end', [exif(6, { start: 25 })]],
  ['in a list of no entries', [exif(6, { entries: 0 })]],
  ['missing from a list said to be long', [exif(0, { entries: 0xffff })]],
  ['cut off', [part(0xe1, exif(6).subarray(4, 26))]],
  ['in the byte order of nobody', [part(0xe1, Buffer.concat([Buffer.from('Exif\0\0XX'), exif(6).subarray(12)]))]],
])('an orientation %s is ignored', async (_n, parts) => {
  const plain = await quarters()
  expect((await squarePicture(withParts(plain, ...parts))).equals(await squarePicture(plain))).toBe(true)
  expect((await drawCard(content, withParts(plain, ...parts))).equals(await drawCard(content, plain))).toBe(true)
})

test.each([['wide', [['R', 'W', 'R']]], ['tall', [['R'], ['W'], ['R']]]])('a square picture is the middle of a %s photo, filled', async (_n, rows) => {
  const square = await squarePicture(await gridJpeg(rows.map((r) => r.map((c) => COLOURS[c])), 100))
  expect(jpegSize(square)).toEqual([256, 256])
  expect(await corners(square, 0, 256, 256)).toBe('WWWW')
})

test('a tiny picture becomes a full square, a see-through one gets the page ground', async () => {
  const tiny = await squarePicture(flatPng(3, 2))
  expect(jpegSize(tiny)).toEqual([256, 256])
  expect(Math.max(...await pixel(tiny, 2, 2), ...await pixel(tiny, 253, 253))).toBeLessThan(12)
  const clear = Buffer.from(await render(container({ style: { width: 50, height: 50 } }), { width: 50, height: 50, format: 'png', emoji: false }))
  for (const [i, v] of (await pixel(await squarePicture(clear), 128, 128)).entries()) expect(Math.abs(v - [0xf3, 0xf2, 0xf2][i])).toBeLessThan(3)
})

test('a square picture carries nothing over from the photo file', async () => {
  const jpeg = withParts(photo, exif(1), part(0xfe, Buffer.from('taken at home')))
  const square = await squarePicture(jpeg)
  expect(jpeg.includes('Exif')).toBe(true)
  expect(square.includes('Exif')).toBe(false)
  expect(square.includes('taken at home')).toBe(false)
  expect(square.length).toBeLessThan(40_000)
  expect(network).not.toHaveBeenCalled()
})

test('a logo on nothing and a title drawn as a picture are plain, a photo is not', async () => {
  const draw = async (backgroundColor: string, share: number) => Buffer.from(await render(container({ style: { width: 1200, height: 630, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor }, children: [
    container({ style: { width: 630 * share, height: 630, backgroundColor: '#c2410c' }, children: [] })] }), { width: 1200, height: 630, format: 'png', emoji: false }))
  expect(await isPlain(await draw('#ffffff', 0.15))).toBe(true)
  expect(await isPlain(await draw('#101010', 0.15))).toBe(true)
  expect(await isPlain(await draw('#ffffff', 0.4))).toBe(false)
  expect(await isPlain(photo)).toBe(false)
})
