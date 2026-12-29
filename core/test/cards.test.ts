import { test, expect, vi } from 'vitest'
import { createCards } from '../src/cards/cards.ts'

const spec = (body: string, photoUrl: string | null = null) => ({ name: 'Ann', body, site: 'RSC', photoUrl })
const settle = () => new Promise((r) => setTimeout(r, 5))
const drawn = (r: Awaited<ReturnType<ReturnType<typeof createCards>['get']>>) => { if (r === 'busy') throw new Error('busy'); return r }

test('draws once per content, and shares a drawing in progress', async () => {
  const draw = vi.fn(async () => { await settle(); return Buffer.from('jpg') })
  const cards = createCards({ draw, loadPhoto: async () => null })
  await Promise.all([cards.get(spec('a')), cards.get(spec('a'))])
  await cards.get(spec('a'))
  expect(draw).toHaveBeenCalledTimes(1)
  await cards.get(spec('b'))
  expect(draw).toHaveBeenCalledTimes(2)
})

test('keeps 200 cards, the oldest leaves first', async () => {
  const draw = vi.fn(async () => Buffer.from('jpg'))
  const cards = createCards({ draw, loadPhoto: async () => null })
  for (let i = 0; i <= 200; i++) await cards.get(spec(`n${i}`))
  await cards.get(spec('n200'))
  expect(draw).toHaveBeenCalledTimes(201)
  await cards.get(spec('n0'))
  expect(draw).toHaveBeenCalledTimes(202)
})

test('four at a time, twenty waiting, then busy; all waiting ones finish', async () => {
  let running = 0, most = 0
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const cards = createCards({
    draw: async () => { most = Math.max(most, ++running); await gate; running--; return Buffer.from('jpg') },
    loadPhoto: async () => null,
  })
  const accepted = Array.from({ length: 24 }, (_, i) => cards.get(spec(`n${i}`)))
  expect(await cards.get(spec('one too many'))).toBe('busy')
  open()
  expect((await Promise.all(accepted)).includes('busy')).toBe(false)
  expect(most).toBe(4)
  expect(await cards.get(spec('later'))).not.toBe('busy')
})

test('a failed photo is drawn without it and tried again after ten minutes', async () => {
  let now = 0
  const loadPhoto = vi.fn<(url: string) => Promise<Buffer | null>>(async () => null)
  const draw = vi.fn(async (_c: unknown, photo: Buffer | null) => Buffer.from(photo ? 'with' : 'without'))
  const cards = createCards({ draw, loadPhoto, now: () => now })
  const s = spec('a', 'https://x.test/p.jpg')
  expect(drawn(await cards.get(s)).complete).toBe(false)
  now = 599_000
  await cards.get(s)
  expect(loadPhoto).toHaveBeenCalledTimes(1)
  now = 601_000
  loadPhoto.mockResolvedValue(Buffer.from('photo'))
  const second = drawn(await cards.get(s))
  expect([second.complete, second.jpeg.toString()]).toEqual([true, 'with'])
})

test('a failed drawing is not kept and frees its place', async () => {
  const draw = vi.fn(async () => Buffer.from('jpg')).mockRejectedValueOnce(new Error('boom'))
  const cards = createCards({ draw, loadPhoto: async () => null })
  await expect(cards.get(spec('a'))).rejects.toThrow('boom')
  expect(drawn(await cards.get(spec('a'))).complete).toBe(true)
})

test('a full queue still returns a kept card that is due for a photo retry', async () => {
  let now = 0
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const cards = createCards({
    draw: async (c) => { if (c.body !== 'kept') await gate; return Buffer.from('jpg') },
    loadPhoto: async () => null, now: () => now,
  })
  const kept = spec('kept', 'https://x.test/p.jpg')
  await cards.get(kept)
  now = 601_000
  const others = Array.from({ length: 24 }, (_, i) => cards.get(spec(`n${i}`)))
  expect(drawn(await cards.get(kept)).complete).toBe(false)
  open()
  await Promise.all(others)
})

test('four failed drawings hand their places on', async () => {
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const cards = createCards({
    draw: async (c) => { if (c.body === 'fifth') return Buffer.from('jpg'); await gate; throw new Error('boom') },
    loadPhoto: async () => null,
  })
  const failing = Promise.allSettled(Array.from({ length: 4 }, (_, i) => cards.get(spec(`n${i}`))))
  const fifth = cards.get(spec('fifth'))
  open()
  expect((await failing).map((r) => r.status)).toEqual(Array(4).fill('rejected'))
  expect(drawn(await fifth).complete).toBe(true)
})
