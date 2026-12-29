import { test, expect, vi, beforeEach } from 'vitest'

// A stand-in for the drawing library that records how much runs at once.
const seen = vi.hoisted(() => ({ photos: 0, mostPhotos: 0, plain: 0, mostPlain: 0, kept: 0, fail: false }))
vi.mock('takumi-js', () => {
  const work = <T>(answer: T) => async (_node: unknown, options: { images?: { cache?: string }[] }): Promise<T> => {
    const photo = !!options.images?.length
    if (options.images?.some((i) => i.cache !== 'none')) seen.kept++
    if (photo) seen.mostPhotos = Math.max(seen.mostPhotos, ++seen.photos)
    else seen.mostPlain = Math.max(seen.mostPlain, ++seen.plain)
    await new Promise((r) => setTimeout(r, 5))
    if (photo) seen.photos--
    else seen.plain--
    if (photo && seen.fail) throw new Error('boom')
    return answer
  }
  return { measure: work({ width: 100, height: 100 }), render: work(Buffer.alloc(64, 255)) }
})
const { drawCard, isReadable, squarePicture } = await import('../src/cards/draw.ts')

const photo = Buffer.from('\xff\xd8\xff and the rest', 'latin1')
const content = { name: 'Ann', body: 'Hello', site: 'RSC' }
beforeEach(() => { Object.assign(seen, { photos: 0, mostPhotos: 0, plain: 0, mostPlain: 0, kept: 0, fail: false }) })

test('photos are opened one at a time; cards without one are drawn side by side', async () => {
  const jobs = [1, 2, 3, 4].flatMap(() => [isReadable(photo), drawCard(content, photo), squarePicture(photo), drawCard(content, null)])
  await Promise.all(jobs)
  expect(seen.mostPhotos).toBe(1)
  expect(seen.kept).toBe(0) // no decoded photo stays in Takumi's memory
  expect(seen.mostPlain).toBe(4)
})

test('a photo that fails lets the next one through', async () => {
  seen.fail = true
  const failed = await Promise.allSettled([drawCard(content, photo), isReadable(photo), squarePicture(photo)])
  expect(failed.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'rejected'])
  seen.fail = false
  expect(await isReadable(photo)).toBe(true)
})
