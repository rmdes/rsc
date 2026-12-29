import { test, expect, vi, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { render } from 'takumi-js'
import { image } from 'takumi-js/helpers'
import { drawCard, isReadable } from '../src/cards/draw.ts'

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

// The colour of one pixel of a finished card.
async function pixel(jpeg: Buffer, x: number, y: number): Promise<number[]> {
  const raw = await render(image({ src: 'card', width: 1200, height: 630 }), { width: 1200, height: 630, format: 'raw', emoji: false, images: [{ src: 'card', data: jpeg }] })
  return [...raw.subarray((y * 1200 + x) * 4, (y * 1200 + x) * 4 + 3)]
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
